// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: presence receipts (feature present1), opt-in per session (join claim receipts: true), signed by
// the server for each such connected peer of kind 'attempt', from the room the server really holds it in, and to that
// peer alone. Without the claim: the 16 features of before and no receipts.

import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {after, before, describe, test} from 'node:test';
import {RECEIPT_AUDIENCE, RECEIPT_LIFETIME, presenceReceipt, verify} from '../src/jwt.js';
import {createLog} from '../src/log.js';
import {FEATURES, PRESENT_FEATURE} from '../src/protocol.js';
import {Rooms} from '../src/rooms.js';
import {PRESENT_EVERY_MS, PRESENT_FIRST_MS, Session} from '../src/session.js';
import {ISSUER, SECRET, delay, fakeSocket, joinAs, makeToken, peerId, roomId, seconds, startServer} from './helpers.js';

/** The 16 features every session sees, and the health answer and the challenge list. */
const SIXTEEN = ['hands1', 'seats1', 'slides1', 'actors1', 'exhibit1', 'floor1', 'dance1', 'goal1', 'world1', 'fly1',
    'poke1', 'follow1', 'message1', 'moderate1', 'onetoone1', 'group1'];

/**
 * A Session on a fake socket that has said hello with a join token, with a clock the test moves. The token asks for
 * receipts (receipts: true) unless the claims say otherwise (receipts: undefined leaves the claim out).
 *
 * @param {Rooms} rooms
 * @param {Object} claims Join claim overrides.
 * @param {{now: number}} clock ms
 * @returns {{session: Session, ws: Object}}
 */
const joined = (rooms, claims, clock) => {
    const ws = fakeSocket();
    const session = new Session(ws, {config: {secret: SECRET, issuers: [ISSUER]}, rooms,
        log: createLog('error', () => undefined), now: () => clock.now});
    const token = makeToken(Object.assign({receipts: true}, claims), {now: seconds(clock.now)});
    ws.emit('message', Buffer.from(JSON.stringify({t: 'hello', token})), false);
    assert.equal(ws.sent[0].t, 'welcome');
    return {session, ws};
};

const newRooms = () => new Rooms({maxRoomPeers: 50, maxRooms: 10, graceMs: 10000, poseHz: 15});
const receipts = (ws) => ws.sent.filter((frame) => frame.t === 'present');

/**
 * Check a receipt's HS256 signature with the shared secret (independently of src/jwt.js) and return its parts.
 *
 * @param {string} receipt
 * @param {string} secret
 * @returns {{header: Object, claims: Object, signed: boolean}}
 */
const open = (receipt, secret) => {
    const [header, payload, signature] = receipt.split('.');
    const expected = createHmac('sha256', secret).update(header + '.' + payload, 'utf8').digest('base64url');
    return {
        header: JSON.parse(Buffer.from(header, 'base64url').toString('utf8')),
        claims: JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
        signed: signature === expected,
    };
};

test('present1 is not a global feature; receipts come every 30 s, the first within about 2 s', () => {
    assert.equal(PRESENT_FEATURE, 'present1');
    assert.deepEqual(FEATURES, SIXTEEN);
    assert.equal(PRESENT_EVERY_MS, 30000);
    assert.ok(PRESENT_FIRST_MS <= 1000);
    assert.equal(RECEIPT_LIFETIME, 120);
});

test('a peer of kind attempt gets signed receipts for its own room, to it alone, every 30 s', () => {
    const clock = {now: Date.now()};
    const rooms = newRooms();
    const a = joined(rooms, {sub: peerId(1), room: roomId(7)}, clock);
    const b = joined(rooms, {sub: peerId(2), room: roomId(7)}, clock);
    // Nothing before the first is due.
    a.session.checkDeadlines(clock.now);
    assert.equal(receipts(a.ws).length, 0);

    clock.now += PRESENT_FIRST_MS;
    a.session.checkDeadlines(clock.now);
    assert.equal(receipts(a.ws).length, 1);
    // Only a's own sweep sends a's receipt: b has none of a's.
    assert.equal(receipts(b.ws).length, 0);

    const frame = receipts(a.ws)[0];
    assert.deepEqual(Object.keys(frame).sort(), ['receipt', 't']);
    const {header, claims, signed} = open(frame.receipt, SECRET);
    assert.equal(signed, true);
    assert.equal(open(frame.receipt, 'another-secret-0123456789abcdef0123456789').signed, false);
    assert.deepEqual(header, {typ: 'JWT', alg: 'HS256'});
    const iat = seconds(clock.now);
    assert.deepEqual(claims, {iss: ISSUER, aud: RECEIPT_AUDIENCE, vrroom: 'present', sub: peerId(1), room: roomId(7),
        iat, exp: iat + 120, v: 1});
    assert.equal(claims.aud, 'vrroom-moodle');

    // Not again until 30 s later.
    clock.now += PRESENT_EVERY_MS - 1;
    a.session.checkDeadlines(clock.now);
    assert.equal(receipts(a.ws).length, 1);
    clock.now += 1;
    a.session.checkDeadlines(clock.now);
    assert.equal(receipts(a.ws).length, 2);
    assert.equal(open(receipts(a.ws)[1].receipt, SECRET).claims.iat, seconds(clock.now));
});

test('a receipt is never accepted as a join token here', () => {
    const receipt = presenceReceipt({iss: ISSUER, sub: peerId(1), room: roomId(1), now: seconds()}, SECRET);
    const result = verify(receipt, SECRET, {purpose: 'join', issuers: [ISSUER], now: seconds()});
    assert.equal(result.ok, false);
    assert.equal(result.why, 'purpose');
});

test('a teacher preview gets no receipts', () => {
    const clock = {now: Date.now()};
    const rooms = newRooms();
    const t = joined(rooms, {sub: peerId(3), room: roomId(7), kind: 'preview'}, clock);
    for (let i = 0; i < 3; i++) {
        clock.now += PRESENT_EVERY_MS;
        t.session.checkDeadlines(clock.now);
    }
    assert.equal(receipts(t.ws).length, 0);
});

test('the receipt names the room the server holds the peer in, also after it moved', () => {
    const clock = {now: Date.now()};
    const rooms = newRooms();
    const a = joined(rooms, {sub: peerId(1), room: roomId(1)}, clock);
    const b = joined(rooms, {sub: peerId(2), room: roomId(2)}, clock);
    clock.now += PRESENT_FIRST_MS;
    a.session.checkDeadlines(clock.now);
    b.session.checkDeadlines(clock.now);
    assert.equal(open(receipts(a.ws)[0].receipt, SECRET).claims.room, roomId(1));
    assert.equal(open(receipts(b.ws)[0].receipt, SECRET).claims.room, roomId(2));
    assert.equal(open(receipts(b.ws)[0].receipt, SECRET).claims.sub, peerId(2));

    // a joins room 3 in a new session: the old one is replaced and gets no more; the new one's receipts say room 3.
    const moved = joined(rooms, {sub: peerId(1), room: roomId(3)}, clock);
    assert.equal(a.ws.closedWith, 4409);
    clock.now += PRESENT_EVERY_MS;
    a.session.checkDeadlines(clock.now);
    moved.session.checkDeadlines(clock.now);
    assert.equal(receipts(a.ws).length, 1);
    assert.equal(receipts(moved.ws).length, 1);
    assert.equal(open(receipts(moved.ws)[0].receipt, SECRET).claims.room, roomId(3));
});

test('no receipts after the peer left, lost its connection or its token ran out', () => {
    const clock = {now: Date.now()};
    const rooms = newRooms();
    const left = joined(rooms, {sub: peerId(1), room: roomId(1)}, clock);
    const lost = joined(rooms, {sub: peerId(2), room: roomId(1)}, clock);
    const expiring = joined(rooms, {sub: peerId(4), room: roomId(1), exp: seconds(clock.now) + 2}, clock);

    left.ws.emit('message', Buffer.from(JSON.stringify({t: 'leave'})), false);
    lost.ws.terminate();
    for (let i = 0; i < 4; i++) {
        clock.now += PRESENT_EVERY_MS;
        for (const one of [left, lost, expiring]) {
            one.session.checkDeadlines(clock.now);
        }
    }
    assert.equal(receipts(left.ws).length, 0);
    assert.equal(receipts(lost.ws).length, 0);
    // The token ran out 2 s after joining: none at 30 s (in the grace after expiry, then closed).
    assert.equal(receipts(expiring.ws).length, 0);
});

test('the receipt carries no issuer when none is given', () => {
    const now = seconds();
    const {claims, signed} = open(presenceReceipt({iss: '', sub: peerId(1), room: roomId(1), now}, SECRET), SECRET);
    assert.equal(signed, true);
    assert.equal(Object.hasOwn(claims, 'iss'), false);
    assert.equal(claims.exp - claims.iat, 120);
});

test('opt-in: without the claim, 16 features and no receipts; with it, present1 in that welcome only, and receipts', () => {
    const clock = {now: Date.now()};
    const rooms = newRooms();
    const old = joined(rooms, {sub: peerId(1), room: roomId(1), receipts: undefined}, clock);
    const other = joined(rooms, {sub: peerId(2), room: roomId(1), receipts: false}, clock);
    const asking = joined(rooms, {sub: peerId(3), room: roomId(1)}, clock);
    assert.deepEqual(old.ws.sent[0].features, SIXTEEN);
    assert.deepEqual(other.ws.sent[0].features, SIXTEEN);
    assert.deepEqual(asking.ws.sent[0].features, [...SIXTEEN, 'present1']);
    for (let i = 0; i < 3; i++) {
        clock.now += PRESENT_EVERY_MS;
        for (const one of [old, other, asking]) {
            one.session.checkDeadlines(clock.now);
        }
    }
    assert.equal(receipts(old.ws).length, 0);
    assert.equal(receipts(other.ws).length, 0);
    assert.equal(receipts(asking.ws).length, 3);
    // No frame of a type an older client does not know.
    for (const one of [old, other]) {
        assert.ok(one.ws.sent.every((frame) => ['welcome', 'join', 'leave', 'state', 'poses'].includes(frame.t)));
    }
});

describe('present1 over the real server', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('only the session that asked gets present1 and receipts; health keeps 16 features', async () => {
        const old = await joinAs(server, {sub: peerId(501), room: roomId(501)});
        const asking = await joinAs(server, {sub: peerId(502), room: roomId(501), receipts: true});
        assert.deepEqual(old.welcome.features, SIXTEEN);
        assert.deepEqual(asking.welcome.features, [...SIXTEEN, 'present1']);

        const frame = await asking.client.next('present', 4000);
        const {claims, signed} = open(frame.receipt, SECRET);
        assert.equal(signed, true);
        assert.equal(claims.sub, peerId(502));
        assert.equal(claims.room, roomId(501));
        await delay(500);
        assert.equal(old.client.frames.some((one) => one.t === 'present'), false);

        const health = await (await fetch(server.http + '/healthz')).json();
        assert.deepEqual(health.features, SIXTEEN);
        old.client.close();
        asking.client.close();
    });
});
