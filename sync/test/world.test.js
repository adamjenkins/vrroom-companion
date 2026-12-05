// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: world messages of the state channel (feature world1) — relayed, never stored, their own bucket.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {LIMITS as CODEC_LIMITS, decode, encode} from '../src/codec.js';
import {createLog} from '../src/log.js';
import {FEATURES, MAX_DATA, MAX_FRAME} from '../src/protocol.js';
import {LIMITS} from '../src/ratelimit.js';
import {Rooms, SKIP_BUFFERED} from '../src/rooms.js';
import {Session} from '../src/session.js';
import {ISSUER, SECRET, STATE, fakeSocket, makeToken, peerId, seconds} from './helpers.js';

/** A valid world message codec string: one body and a hold. */
const WORLD = encode('state', {t: 'w', sc: 'scene1', n: 1, b: [['ball', 1, 1.5, 0, 0, 0, 0, 1, 0]],
    h: [['ball', peerId(1)]]});

/**
 * Rooms with test defaults.
 *
 * @returns {Rooms}
 */
const makeRooms = () => new Rooms({maxRoomPeers: 50, maxRooms: 10, graceMs: 10000, poseHz: 15});

/**
 * A joined Session on a fake socket with a frozen clock.
 *
 * @param {Rooms} rooms
 * @param {number} n Peer number.
 * @param {number} now ms
 * @returns {{session: Session, ws: Object}}
 */
const joined = (rooms, n, now) => {
    const ws = fakeSocket();
    const config = {secret: SECRET, issuers: [ISSUER]};
    const session = new Session(ws, {config, rooms, log: createLog('error', () => undefined), now: () => now});
    ws.emit('message', Buffer.from(JSON.stringify({t: 'hello', token: makeToken({sub: peerId(n)}, {now: seconds(now)})})), false);
    assert.equal(ws.sent[0].t, 'welcome');
    return {session, ws};
};

/**
 * Send a frame to a fake socket.
 *
 * @param {Object} ws
 * @param {Object} frame
 */
const deliver = (ws, frame) => ws.emit('message', Buffer.from(JSON.stringify(frame)), false);

/**
 * State frames a fake socket received.
 *
 * @param {Object} ws
 * @returns {Object[]}
 */
const states = (ws) => ws.sent.filter((frame) => frame.t === 'state');

test('the server announces world1; the world limits fit the frame limits', () => {
    assert.ok(FEATURES.includes('world1'));
    assert.equal(CODEC_LIMITS.world, 1800);
    assert.ok(CODEC_LIMITS.world <= MAX_DATA);
    // JSON escaping at most doubles d inside the frame.
    assert.ok(2 * CODEC_LIMITS.world + 100 <= MAX_FRAME);
    assert.deepEqual({...LIMITS.world}, {rate: 30, burst: 60});
    assert.deepEqual({...LIMITS.all}, {rate: 80, burst: 160});
    assert.ok(LIMITS.all.rate >= LIMITS.pose.rate + LIMITS.world.rate + LIMITS.state.rate);
});

test('a world message is relayed to the others, not to the sender', () => {
    assert.equal(typeof WORLD, 'string');
    assert.equal(decode('state', WORLD).t, 'w');
    const now = Date.now();
    const rooms = makeRooms();
    const a = joined(rooms, 1, now);
    const b = joined(rooms, 2, now);
    const c = joined(rooms, 3, now);
    deliver(a.ws, {t: 'state', d: WORLD});
    assert.deepEqual(states(b.ws), [{t: 'state', p: peerId(1), d: WORLD}]);
    assert.deepEqual(states(c.ws), [{t: 'state', p: peerId(1), d: WORLD}]);
    assert.equal(states(a.ws).length, 0);
    assert.equal(a.session.malformed, 0);
});

test('a receiver that has fallen behind skips world messages instead of being closed as slow', () => {
    const now = Date.now();
    const rooms = makeRooms();
    const a = joined(rooms, 1, now);
    const b = joined(rooms, 2, now);
    const c = joined(rooms, 3, now);
    // b's link is backed up past the pose-skip mark; c is fine.
    b.ws.bufferedAmount = SKIP_BUFFERED + 1;
    deliver(a.ws, {t: 'state', d: WORLD});
    assert.equal(states(b.ws).length, 0);
    assert.deepEqual(states(c.ws), [{t: 'state', p: peerId(1), d: WORLD}]);
    // Ordinary states are stored and still go to everyone: a late joiner's welcome would not repeat them.
    deliver(a.ws, {t: 'state', d: STATE});
    assert.deepEqual(states(b.ws), [{t: 'state', p: peerId(1), d: STATE}]);
    // Once b has caught up, world messages reach it again.
    b.ws.bufferedAmount = 0;
    deliver(a.ws, {t: 'state', d: WORLD});
    assert.deepEqual(states(b.ws).slice(-1), [{t: 'state', p: peerId(1), d: WORLD}]);
});

test('a world message with to goes to that peer only', () => {
    const now = Date.now();
    const rooms = makeRooms();
    const a = joined(rooms, 1, now);
    const b = joined(rooms, 2, now);
    const c = joined(rooms, 3, now);
    deliver(a.ws, {t: 'state', d: WORLD, to: peerId(3)});
    assert.equal(states(b.ws).length, 0);
    assert.deepEqual(states(c.ws), [{t: 'state', p: peerId(1), d: WORLD}]);
});

test('a world message is never stored: a late joiner gets the last plain state', () => {
    const now = Date.now();
    const rooms = makeRooms();
    const a = joined(rooms, 1, now);
    joined(rooms, 2, now);
    deliver(a.ws, {t: 'state', d: STATE});
    deliver(a.ws, {t: 'state', d: WORLD});
    const late = joined(rooms, 3, now);
    const welcome = late.ws.sent[0];
    assert.equal(welcome.peers.find((peer) => peer.p === peerId(1)).s, STATE);

    // Someone who only ever sent world messages has no stored state.
    const d = joined(rooms, 4, now);
    deliver(d.ws, {t: 'state', d: WORLD});
    const later = joined(rooms, 5, now);
    assert.equal(later.ws.sent[0].peers.find((peer) => peer.p === peerId(4)).s, null);
});

test('rooms.relayWorld broadcasts without storing', () => {
    const now = Date.now();
    const rooms = makeRooms();
    const a = joined(rooms, 1, now);
    const b = joined(rooms, 2, now);
    rooms.relayWorld(a.session.room, a.session.peer, WORLD);
    assert.deepEqual(states(b.ws), [{t: 'state', p: peerId(1), d: WORLD}]);
    assert.equal(a.session.peer.state ?? null, null);
});

test('world messages take from their own bucket, not the state bucket', () => {
    const now = Date.now();
    const rooms = makeRooms();
    const a = joined(rooms, 1, now);
    const b = joined(rooms, 2, now);
    // 20 world messages in the same instant all pass (the state bucket would stop at 8).
    for (let i = 0; i < 20; i++) {
        deliver(a.ws, {t: 'state', d: WORLD});
    }
    assert.equal(states(b.ws).length, 20);
    // They did not use up the state bucket; 9 plain states do not all pass (burst 8).
    for (let i = 0; i < 9; i++) {
        deliver(a.ws, {t: 'state', d: STATE});
    }
    const received = states(b.ws);
    assert.equal(received.filter((frame) => frame.d === STATE).length, LIMITS.state.burst);
    // The world bucket stops at its burst.
    for (let i = 0; i < 60; i++) {
        deliver(a.ws, {t: 'state', d: WORLD});
    }
    assert.equal(states(b.ws).filter((frame) => frame.d === WORLD).length, LIMITS.world.burst);
    assert.equal(a.ws.closedWith, null);
    assert.equal(a.ws.sent.filter((frame) => frame.t === 'error').length, 0);
});

test('a world message over 1800 bytes is malformed and not relayed', () => {
    const bodies = [];
    let text = '';
    for (let i = 0; Buffer.byteLength(text, 'utf8') <= CODEC_LIMITS.world; i++) {
        bodies.push(['box' + i, i % 100, 1, 0, 0, 0, 0, 1, 0]);
        text = JSON.stringify({t: 'w', sc: 'scene1', n: 2, b: bodies});
    }
    assert.ok(Buffer.byteLength(text, 'utf8') > CODEC_LIMITS.world);
    // Short enough for the frame parser, so the codec is what refuses it.
    assert.ok(text.length <= MAX_DATA);
    assert.equal(decode('state', text), null);

    const now = Date.now();
    const rooms = makeRooms();
    const a = joined(rooms, 1, now);
    const b = joined(rooms, 2, now);
    deliver(a.ws, {t: 'state', d: text});
    assert.equal(a.session.malformed, 1);
    assert.equal(states(b.ws).length, 0);
    // A bad world message also counts as malformed.
    deliver(a.ws, {t: 'state', d: JSON.stringify({t: 'w', sc: 'not a scene!', n: 1})});
    assert.equal(a.session.malformed, 2);
    assert.equal(states(b.ws).length, 0);
});
