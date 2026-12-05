// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: diagnostics — join_refused lines, the LiveKit probe, the status in /healthz and the challenge.

import assert from 'node:assert/strict';
import {after, before, describe, test} from 'node:test';
import {createRefusalLog, serviceStatus} from '../src/diagnostics.js';
import {verify} from '../src/jwt.js';
import {createLiveKitAdmin, LIST_PATH} from '../src/livekit_admin.js';
import {
    captureLog, connect, ISSUER, makeTestToken, makeToken, peerId, roomId, SECRET, seconds, startServer,
} from './helpers.js';

const KEY = 'APIkey0123';
const LKSECRET = 'livekit-secret-0123456789abcdef0123456789';

/**
 * The JSON log lines with a given event.
 *
 * @param {string[]} lines
 * @param {string} event
 * @returns {Object[]}
 */
const events = (lines, event) => lines.map((line) => JSON.parse(line)).filter((entry) => entry.event === event);

test('verify names the failed check', () => {
    const now = seconds();
    const opts = {purpose: 'join', issuers: [ISSUER], now};
    assert.equal(verify('junk', SECRET, opts).why, 'shape');
    assert.equal(verify(makeToken({}, {now, secret: 'another-secret-0123456789abcdef01234'}), SECRET, opts).why, 'signature');
    assert.equal(verify(makeToken({iss: 'https://other.example.org'}, {now}), SECRET, opts).why, 'issuer');
    assert.equal(verify(makeToken({vrroom: 'observe'}, {now}), SECRET, opts).why, 'purpose');
    assert.equal(verify(makeToken({sub: 'not-a-peer'}, {now}), SECRET, opts).why, 'claims');
    assert.equal(verify(makeToken({exp: now - 1, iat: now - 100, nbf: now - 100}, {now}), SECRET, opts).why, 'expired');
    assert.equal(verify(makeToken({nbf: now + 600, iat: now, exp: now + 200}, {now}), SECRET, opts).why, 'times');
    assert.equal(verify(makeToken({}, {now}), SECRET, opts).ok, true);
});

test('the refusal log writes a reason at most once a minute and counts the rest', () => {
    const {log, lines} = captureLog();
    let time = 1000000;
    const refusals = createRefusalLog(log, () => time);
    refusals.report('join_refused', 'signature');
    refusals.report('join_refused', 'signature');
    refusals.report('join_refused', 'signature');
    refusals.report('join_refused', 'origin');
    refusals.report('join_refused', 'a name, perhaps');
    time += 60000;
    refusals.report('join_refused', 'signature');
    const entries = events(lines, 'join_refused');
    assert.deepEqual(entries.map((entry) => [entry.level, entry.reason, entry.suppressed]), [
        ['warn', 'signature', 0],
        ['warn', 'origin', 0],
        ['warn', 'other', 0],
        ['warn', 'signature', 2],
    ]);
});

test('the refusal log counts every refusal of the last hour per reason, also the ones it does not write', () => {
    const {log} = captureLog();
    let time = 60000 * 1000;
    const refusals = createRefusalLog(log, () => time);
    assert.deepEqual(refusals.recent(), {minutes: 60, total: 0, reasons: {}});
    refusals.report('join_refused', 'signature');
    refusals.report('join_refused', 'signature');
    refusals.report('join_refused', 'a name, perhaps');
    refusals.report('session_protocol', 'malformed');
    assert.deepEqual(refusals.recent(), {minutes: 60, total: 4, reasons: {signature: 2, other: 1, malformed: 1}});
    // 30 minutes later: an origin refusal; both minutes count.
    time += 30 * 60000;
    refusals.report('join_refused', 'origin');
    assert.deepEqual(refusals.recent(), {minutes: 60, total: 5, reasons: {signature: 2, other: 1, malformed: 1, origin: 1}});
    // 60 minutes after the first ones, they have left the hour; the origin one stays.
    time += 30 * 60000;
    assert.deepEqual(refusals.recent(), {minutes: 60, total: 1, reasons: {origin: 1}});
    // After another hour nothing is left, and old minutes are dropped when the next refusal comes.
    time += 61 * 60000;
    assert.deepEqual(refusals.recent(), {minutes: 60, total: 0, reasons: {}});
    refusals.report('join_refused', 'full');
    assert.deepEqual(refusals.recent(), {minutes: 60, total: 1, reasons: {full: 1}});
});

test('the service is degraded only when voice is set up and LiveKit fails', () => {
    for (const [livekit, status] of [['off', 'ok'], ['unknown', 'ok'], ['ok', 'ok'], ['incomplete', 'degraded'],
        ['unauthorised', 'degraded'], ['unreachable', 'degraded']]) {
        assert.deepEqual(serviceStatus({livekit, startedAt: 0, now: 61500}), {status, livekit, uptime: 61});
    }
});

test('the LiveKit probe lists rooms with a roomList grant and maps the answer', async () => {
    const requests = [];
    let answer = 200;
    const fetch = async (url, init) => {
        requests.push({url, init});
        if (answer === 0) {
            throw new Error('ECONNREFUSED');
        }
        return new Response('{"rooms":[]}', {status: answer});
    };
    const admin = createLiveKitAdmin({url: 'http://127.0.0.1:7880', key: KEY, secret: LKSECRET}, {fetch, now: () => 1700000000000});
    assert.equal(await admin.probe(), 'ok');
    assert.equal(requests[0].url, 'http://127.0.0.1:7880' + LIST_PATH);
    assert.equal(requests[0].init.method, 'POST');
    assert.equal(requests[0].init.body, '{}');
    const token = requests[0].init.headers.Authorization.replace(/^Bearer /, '');
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    assert.deepEqual(claims.video, {roomList: true});
    assert.equal(claims.iss, KEY);
    for (const [status, state] of [[401, 'unauthorised'], [403, 'unauthorised'], [500, 'unreachable'], [0, 'unreachable']]) {
        answer = status;
        assert.equal(await admin.probe(), state);
    }
    assert.equal(await createLiveKitAdmin({}, {fetch}).probe(), 'off');
});

describe('the running service', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('refused joins are logged with their reason and nothing personal', async () => {
        const now = seconds();
        const bad = await connect(server.url);
        bad.send({t: 'hello', token: makeToken({sub: peerId(301), room: roomId(301)}, {now, secret: 'wrong-secret-0123456789abcdef0123456'})});
        assert.equal((await bad.closed).code, 4401);
        const foreign = await connect(server.url);
        foreign.send({t: 'hello', token: makeToken({sub: peerId(302), iss: 'https://other.example.org'}, {now})});
        assert.equal((await foreign.closed).code, 4403);
        await assert.rejects(connect(server.url, {origin: 'https://evil.example.com'}), (error) => error.status === 403);
        await assert.rejects(connect(server.url, {protocol: 'vrroom-sync.9'}), (error) => error.status === 400);
        const early = await connect(server.url);
        early.send({t: 'ping', n: 1});
        assert.deepEqual(await early.closed, {code: 4000, reason: 'protocol'});

        const reasons = events(server.lines, 'join_refused').map((entry) => entry.reason).sort();
        assert.deepEqual(reasons, ['issuer', 'origin', 'protocol', 'signature', 'subprotocol']);
        const text = server.lines.join('\n');
        for (const secret of [peerId(301), peerId(302), roomId(301), 'other.example.org', 'evil.example.com']) {
            assert.equal(text.includes(secret), false);
        }
        // The admin challenge reports the same refusals of the last hour, as counts only.
        const answer = await (await fetch(server.http + '/v1/challenge', {
            headers: {Authorization: 'Bearer ' + makeTestToken({nonce: '0123456789abcdef0123456789abcdef'})},
        })).json();
        assert.deepEqual(answer.refused, {minutes: 60, total: 5,
            reasons: {signature: 1, issuer: 1, origin: 1, subprotocol: 1, protocol: 1}});
    });
});

describe('a service whose LiveKit does not answer', () => {
    let server;
    let status = 503;
    before(async () => {
        server = await startServer({
            LIVEKIT_API_URL: 'http://127.0.0.1:7880',
            LIVEKIT_API_KEY: KEY,
            LIVEKIT_API_SECRET: LKSECRET,
        }, {
            fetch: async () => new Response('', {status}),
        });
        await server.app.probeLiveKit();
    });
    after(() => server.close());

    test('/healthz and the challenge say degraded, and the change is logged', async () => {
        const health = await (await fetch(server.http + '/healthz')).json();
        assert.equal(health.status, 'degraded');
        assert.equal(health.livekit, 'unreachable');
        const answer = await fetch(server.http + '/v1/challenge', {
            headers: {Authorization: 'Bearer ' + makeTestToken()},
        });
        const body = await answer.json();
        assert.equal(body.status.status, 'degraded');
        assert.equal(body.status.livekit, 'unreachable');
        assert.equal(body.livekitadmin, true);
        assert.deepEqual(events(server.lines, 'livekit_status').map((entry) => [entry.level, entry.status]),
            [['warn', 'unreachable']]);

        status = 200;
        await server.app.probeLiveKit();
        const healthy = await (await fetch(server.http + '/healthz')).json();
        assert.equal(healthy.status, 'ok');
        assert.equal(healthy.livekit, 'ok');
        assert.deepEqual(events(server.lines, 'livekit_status').map((entry) => entry.status), ['unreachable', 'ok']);
    });
});
