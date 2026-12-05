// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: a local end-to-end run of the real service process, with no Moodle and no LiveKit.
//
// Starts `node src/server.js` on 127.0.0.1 with a throw-away secret, then plays the part of Moodle
// (the connection test and its pre-flight keys) and of two browsers in one room (poses with hands,
// states, a short drop-out inside the grace time, a real leave after it, and refused joins). Prints
// one line per check and stops the service at the end, whatever happened.
//
//   cd sync && node tools/e2e-local.mjs            # port 18090
//   E2E_PORT=18191 node tools/e2e-local.mjs

import {spawn} from 'node:child_process';
import {createHmac, randomBytes} from 'node:crypto';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {WebSocket} from 'ws';
import {encode} from '../src/codec.js';
import {sign} from '../src/jwt.js';
import {SUBPROTOCOL} from '../src/protocol.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.E2E_PORT || 18090);
const HTTP = `http://127.0.0.1:${PORT}`;
const WS = `ws://127.0.0.1:${PORT}/sync`;
const ISSUER = 'https://moodle.e2e.invalid';
const SECRET = randomBytes(32).toString('hex');
const GRACE = 2;
const ROOM = 'r' + randomBytes(16).toString('hex');
const ANA = randomBytes(16).toString('hex');
const BEN = randomBytes(16).toString('hex');

const results = [];
const logs = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Math.floor(Date.now() / 1000);

/**
 * Record one check.
 *
 * @param {string} name
 * @param {boolean} ok
 * @param {string} [detail]
 */
const check = (name, ok, detail = '') => {
    results.push({name, ok});
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}\n`);
};

const joinToken = (sub, name, overrides = {}) => sign(Object.assign({
    iss: ISSUER, aud: 'vrroom-sync', sub, room: ROOM, name, kind: 'attempt', max: 50,
    iat: now(), nbf: now(), exp: now() + 300, vrroom: 'join', v: 1,
}, overrides), overrides.secret || SECRET);

/**
 * A browser-like client: queued frames and a wait for the next frame of a type.
 *
 * @param {{origin?: string}} options
 * @returns {Promise<Object>}
 */
const open = (options = {}) => new Promise((resolve, reject) => {
    const ws = new WebSocket(WS, [SUBPROTOCOL], {origin: options.origin || new URL(ISSUER).origin});
    const frames = [];
    const waiters = [];
    const closed = new Promise((done) => ws.on('close', (code, reason) => done({code, reason: reason.toString()})));
    const flush = () => {
        for (const waiter of [...waiters]) {
            const index = frames.findIndex(waiter.match);
            if (index !== -1) {
                waiters.splice(waiters.indexOf(waiter), 1);
                clearTimeout(waiter.timer);
                waiter.resolve(frames.splice(index, 1)[0]);
            }
        }
    };
    ws.on('message', (data) => {
        frames.push(JSON.parse(data.toString()));
        flush();
    });
    ws.once('error', (error) => reject(error));
    ws.once('open', () => resolve({
        ws, frames, closed,
        send: (value) => ws.send(JSON.stringify(value)),
        next: (match, timeout = 3000) => new Promise((done, fail) => {
            const test = typeof match === 'string' ? (frame) => frame.t === match : match;
            const waiter = {match: test, resolve: done, timer: setTimeout(() => {
                waiters.splice(waiters.indexOf(waiter), 1);
                fail(new Error('timeout'));
            }, timeout)};
            waiters.push(waiter);
            flush();
        }),
    }));
});

const join2 = async (sub, name) => {
    const client = await open();
    client.send({t: 'hello', token: joinToken(sub, name)});
    return {client, welcome: await client.next('welcome')};
};

const HAND_L = [-0.2, 1.2, -0.3, 0, 0, 0, 1];
const HAND_R = [0.25, 1.2, -0.3, 0, 0, 0, 1];
const pose = (q, extra = {}) => encode('pose', Object.assign({
    t: 'p', q, ts: Date.now(), sc: 'scene1', m: 'vr', h: [0, 1.6, q / 100, 0, 0, 0, 1], l: HAND_L, r: HAND_R,
}, extra));

const run = async () => {
    // 1. Health, as the container check and the browser pre-flight see it.
    const health = await fetch(HTTP + '/healthz', {headers: {Origin: new URL(ISSUER).origin}});
    const body = await health.json();
    check('/healthz answers ok with features hands1', body.status === 'ok' && body.features.includes('hands1'),
        JSON.stringify(body));
    check('/healthz allows this site\'s pages to read it (CORS)',
        health.headers.get('access-control-allow-origin') === new URL(ISSUER).origin);
    const foreign = await fetch(HTTP + '/healthz', {headers: {Origin: 'https://other.e2e.invalid'}});
    await foreign.json();
    check('/healthz does not allow another site', foreign.headers.get('access-control-allow-origin') === null);

    // 2. Moodle's connection test and its pre-flight keys.
    const nonce = randomBytes(16).toString('hex');
    const test = sign({iss: ISSUER, aud: 'vrroom-sync', vrroom: 'test', v: 1, nonce, iat: now(), nbf: now(),
        exp: now() + 60}, SECRET);
    const answer = await (await fetch(HTTP + '/v1/challenge', {headers: {Authorization: 'Bearer ' + test}})).json();
    const mac = createHmac('sha256', SECRET).update(`vrroom-sync/challenge/1\n${nonce}\n${ISSUER}\n${answer.ts}`)
        .digest('hex');
    check('challenge MAC matches what Moodle computes', answer.mac === mac);
    check('challenge says origin allowed, limits and status', answer.origin === 'allowed' &&
        answer.limits.peers === 50 && answer.status.status === 'ok' && answer.status.livekit === 'off',
        JSON.stringify({origin: answer.origin, limits: answer.limits, status: answer.status, features: answer.features}));

    // 3. Two people in one room.
    const ana = await join2(ANA, 'Ana');
    const ben = await join2(BEN, 'Ben');
    check('both get welcome with features hands1', ana.welcome.features.includes('hands1') &&
        ben.welcome.features.includes('hands1'));
    const joined = await ana.client.next((frame) => frame.t === 'join' && frame.peer.p === BEN);
    check('Ana is told Ben joined', !!joined);

    ana.client.send({t: 'pose', d: pose(1, {g: [1, 0.2, 2, 0.95]})});
    const got = await ben.client.next((frame) => frame.t === 'poses' && frame.b.some(([p]) => p === ANA));
    const relayed = JSON.parse(got.b.find(([p]) => p === ANA)[1]);
    check('Ben receives Ana\'s head and both hands', relayed.h.length === 7 && relayed.l.length === 7 &&
        relayed.r.length === 7);
    check('Ben receives Ana\'s gestures (left point, right grip)', JSON.stringify(relayed.g) === '[1,0.2,2,0.95]',
        JSON.stringify(relayed.g));
    ben.client.send({t: 'pose', d: encode('pose', {t: 'p', q: 1, ts: Date.now(), sc: 'scene1', m: '3d',
        h: [1, 1.6, 0, 0, 0, 0, 1], l: null, r: null})});
    const back = await ana.client.next((frame) => frame.t === 'poses' && frame.b.some(([p]) => p === BEN));
    check('Ana receives Ben\'s desktop pose, without hands', !Object.hasOwn(JSON.parse(back.b.find(([p]) => p === BEN)[1]), 'g'));

    ana.client.send({t: 'state', d: encode('state', {t: 's', m: 'vr', sc: 'scene1', mic: 'on'})});
    const st = await ben.client.next((frame) => frame.t === 'state' && frame.p === ANA);
    check('Ben receives Ana\'s state (mode, mic)', JSON.parse(st.d).mic === 'on');

    // 4. Ben's connection drops and comes back inside the grace time: Ana sees no leave.
    ben.client.ws.terminate();
    await delay(500);
    const again = await join2(BEN, 'Ben');
    await delay(GRACE * 1000 + 500);
    check(`a drop-out shorter than the grace time (${GRACE} s) shows no leave`,
        !ana.client.frames.some((frame) => frame.t === 'leave'));

    // 5. Ana's connection drops for good: Ben sees her leave after the grace time.
    ana.client.ws.terminate();
    const left = await again.client.next((frame) => frame.t === 'leave' && frame.p === ANA, GRACE * 1000 + 3000);
    check('a real drop-out shows as leaving after the grace time', !!left, JSON.stringify(left));
    again.client.ws.close();

    // 6. Refused joins are logged with a reason.
    const bad = await open();
    bad.send({t: 'hello', token: joinToken(randomBytes(16).toString('hex'), 'X', {secret: 'w'.repeat(40)})});
    const badClose = await bad.closed;
    let refusedOrigin = false;
    try {
        await open({origin: 'https://other.e2e.invalid'});
    } catch (error) {
        refusedOrigin = /403/.test(error.message);
    }
    await delay(300);
    const reasons = logs.filter((entry) => entry.event === 'join_refused').map((entry) => entry.reason);
    check('a wrong secret is refused (4401) and logged as signature', badClose.code === 4401 &&
        reasons.includes('signature'));
    check('another site is refused (HTTP 403) and logged as origin', refusedOrigin && reasons.includes('origin'));
    const nonce2 = randomBytes(16).toString('hex');
    const test2 = sign({iss: ISSUER, aud: 'vrroom-sync', vrroom: 'test', v: 1, nonce: nonce2, iat: now(), nbf: now(),
        exp: now() + 60}, SECRET);
    const later = await (await fetch(HTTP + '/v1/challenge', {headers: {Authorization: 'Bearer ' + test2}})).json();
    check('the challenge counts the refusals of the last hour', later.refused && later.refused.minutes === 60 &&
        later.refused.reasons.signature === 1 && later.refused.reasons.origin === 1 && later.refused.total === 2,
        JSON.stringify(later.refused));
    const text = JSON.stringify(logs);
    check('no names or ids in the log', ![ANA, BEN, ROOM, 'Ana', 'Ben'].some((value) => text.includes(value)));
};

const child = spawn(process.execPath, [join(HERE, '..', 'src', 'server.js')], {
    env: {
        PATH: process.env.PATH,
        VRROOM_SYNC_SECRET: SECRET,
        VRROOM_SYNC_ISSUERS: ISSUER,
        VRROOM_SYNC_LISTEN: `127.0.0.1:${PORT}`,
        VRROOM_SYNC_GRACE_SECONDS: String(GRACE),
        VRROOM_SYNC_LOG_LEVEL: 'info',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
});
let buffer = '';
const collect = (chunk) => {
    buffer += chunk.toString();
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        try {
            logs.push(JSON.parse(line));
        } catch (e) {
            logs.push({raw: line});
        }
    }
};
child.stdout.on('data', collect);
child.stderr.on('data', collect);
const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({code, signal})));

let failure = null;
try {
    for (let i = 0; i < 50 && !logs.some((entry) => entry.event === 'listening'); i++) {
        await delay(100);
    }
    check('the service starts and listens', logs.some((entry) => entry.event === 'listening'));
    await run();
} catch (error) {
    failure = error;
    check('run finished without an error', false, error.message);
} finally {
    child.kill('SIGTERM');
    const end = await Promise.race([exited, delay(6000).then(() => null)]);
    if (end === null) {
        child.kill('SIGKILL');
    }
    check('the service stopped cleanly', end !== null, end ? JSON.stringify(end) : 'killed');
}
const failed = results.filter((result) => !result.ok).length;
process.stdout.write(`\n${results.length - failed} passed, ${failed} failed\n`);
process.exitCode = failed || failure ? 1 : 0;
