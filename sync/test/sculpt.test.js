// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: sculpting extension — room epoch, op sequencing, ring limits, replay and gap,
// the op rate limit through Session, and the whole flow end to end.

import assert from 'node:assert/strict';
import {after, before, describe, test} from 'node:test';
import {createLog} from '../src/log.js';
import {MAX_REPLAY_FRAME} from '../src/protocol.js';
import {LIMITS} from '../src/ratelimit.js';
import {RING_MAX_BYTES, RING_MAX_OPS, Rooms, SKIP_BUFFERED, newEpoch} from '../src/rooms.js';
import {checkOp} from '../src/sculptcodec.js';
import {Session} from '../src/session.js';
import {ISSUER, SECRET, fakeSession, fakeSocket, joinAs, makeClaims, makeToken, peerId, roomId, seconds, startServer}
    from './helpers.js';

const T0 = 1760000000000;

/** A well-formed op string. */
const OP = '{"k":"add","s":1,"i":1,"p":[0,0,0],"r":0.02,"st":0.5}';

/**
 * An op string with a given op index.
 *
 * @param {number} i
 * @returns {string}
 */
const opAt = (i) => `{"k":"save","i":${i}}`;

/**
 * Rooms with test defaults and numbered epochs.
 *
 * @param {Object} overrides
 * @returns {Rooms}
 */
const makeRooms = (overrides = {}) => {
    let count = 0;
    return new Rooms(Object.assign({
        maxRoomPeers: 50,
        maxRooms: 1000,
        graceMs: 10000,
        poseHz: 15,
        epoch: () => (++count).toString(16).padStart(16, '0'),
    }, overrides));
};

/**
 * A fake session that also keeps the raw frames.
 *
 * @returns {Object}
 */
const rawSession = () => {
    const session = fakeSession();
    session.raw = [];
    const send = session.send;
    session.send = function(frame) {
        this.raw.push(frame);
        send.call(this, frame);
    };
    return session;
};

/**
 * Admit a fake session as peer n.
 *
 * @param {Rooms} rooms
 * @param {number} n
 * @param {Object} overrides Claim overrides.
 * @returns {Object} The session (with room and peer set).
 */
const admit = (rooms, n, overrides = {}) => {
    const session = rawSession();
    const result = rooms.admit(session, makeClaims(Object.assign({sub: peerId(n), name: 'Person ' + n}, overrides)), T0);
    assert.deepEqual(result, {ok: true});
    return session;
};

/**
 * Admit a peer and complete a replay from 0, so that it receives live ops.
 *
 * @param {Rooms} rooms
 * @param {number} n
 * @param {Object} overrides
 * @returns {Object}
 */
const admitLive = (rooms, n, overrides = {}) => {
    const session = admit(rooms, n, overrides);
    rooms.requestReplay(session.room, session.peer, 0);
    assert.equal(session.of('replayed').length, 1);
    return session;
};

/**
 * All op entries a session received, in order.
 *
 * @param {Object} session
 * @returns {Object[]}
 */
const entries = (session) => session.of('ops').flatMap((frame) => frame.ops);

describe('mesh ops', () => {
    test('are sequenced, delivered and replayed like clay ops, through the shape check', () => {
        const rooms = makeRooms();
        const a = admitLive(rooms, 1);
        const op = '{"k":"msel","i":2,"md":"v","sm":"set","ids":[0,9007199254740991]}';
        rooms.appendOp(a.room, a.peer, checkOp(op));
        assert.deepEqual(entries(a).map((entry) => [entry.n, entry.d]), [[1, op]]);
        const b = admit(rooms, 2);
        rooms.requestReplay(b.room, b.peer, 0);
        assert.deepEqual(entries(b).map((entry) => [entry.n, entry.p, entry.d]), [[1, peerId(1), op]]);
    });
});

describe('room instance', () => {
    test('welcome carries the room epoch and seq; every peer of the instance shares them', () => {
        const rooms = makeRooms();
        const a = admitLive(rooms, 1);
        assert.deepEqual(a.of('welcome')[0].sculpt, {epoch: '0000000000000001', seq: 0});
        rooms.appendOp(a.room, a.peer, OP);
        rooms.appendOp(a.room, a.peer, OP);
        const b = admit(rooms, 2);
        assert.deepEqual(b.of('welcome')[0].sculpt, {epoch: '0000000000000001', seq: 2});
    });

    test('a room created after it emptied gets a new epoch and seq 0', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        rooms.appendOp(a.room, a.peer, OP);
        rooms.remove(a.room, a.peer, 'left');
        assert.equal(rooms.counts().rooms, 0);
        const b = admit(rooms, 2);
        assert.deepEqual(b.of('welcome')[0].sculpt, {epoch: '0000000000000002', seq: 0});
        assert.notEqual(b.room, a.room);
    });

    test('an away peer keeps the instance; a return within the grace sees the same epoch', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        rooms.appendOp(a.room, a.peer, OP);
        rooms.away(a.room, a.peer, T0);
        const again = admit(rooms, 1);
        assert.deepEqual(again.of('welcome')[0].sculpt, {epoch: '0000000000000001', seq: 1});
    });

    test('rooms keep separate epochs and sequence numbers', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1, {room: roomId(1)});
        const b = admit(rooms, 2, {room: roomId(2)});
        assert.equal(rooms.appendOp(a.room, a.peer, OP), 1);
        assert.equal(rooms.appendOp(a.room, a.peer, OP), 2);
        assert.equal(rooms.appendOp(b.room, b.peer, OP), 1);
        assert.notEqual(a.room.epoch, b.room.epoch);
    });

    test('the default epoch is 16 random lowercase hex characters', () => {
        const seen = new Set();
        for (let n = 0; n < 50; n++) {
            const epoch = newEpoch();
            assert.match(epoch, /^[0-9a-f]{16}$/);
            seen.add(epoch);
        }
        assert.equal(seen.size, 50);
        const rooms = new Rooms({maxRoomPeers: 50, maxRooms: 10, graceMs: 0, poseHz: 15});
        const a = admit(rooms, 1);
        assert.match(a.of('welcome')[0].sculpt.epoch, /^[0-9a-f]{16}$/);
    });
});

describe('sequencing', () => {
    test('each op gets n = ++seq and goes to every live peer, the sender included', () => {
        const rooms = makeRooms();
        const a = admitLive(rooms, 1);
        const b = admitLive(rooms, 2);
        const c = admit(rooms, 3);
        assert.equal(rooms.appendOp(a.room, a.peer, opAt(1)), 1);
        assert.equal(rooms.appendOp(b.room, b.peer, opAt(1)), 2);
        const expected = [{n: 1, p: peerId(1), d: opAt(1)}, {n: 2, p: peerId(2), d: opAt(1)}];
        assert.deepEqual(entries(a), expected);
        assert.deepEqual(entries(b), expected);
        assert.deepEqual(a.of('ops')[0], {t: 'ops', ops: [expected[0]]});
        // A peer that has not replayed yet receives no live ops: the replay brings them.
        assert.equal(c.of('ops').length, 0);
        rooms.requestReplay(c.room, c.peer, 0);
        assert.deepEqual(entries(c), expected);
        assert.deepEqual(c.of('ops')[0].r, 1);
        assert.deepEqual(c.of('replayed'), [{t: 'replayed', seq: 2}]);
        rooms.appendOp(a.room, a.peer, opAt(2));
        assert.deepEqual(entries(c).at(-1), {n: 3, p: peerId(1), d: opAt(2)});
        assert.equal(c.of('ops').at(-1).r, undefined);
    });

    test('a takeover by a new session of the same peer starts without live ops', () => {
        const rooms = makeRooms();
        const a = admitLive(rooms, 1);
        const a2 = admit(rooms, 1);
        rooms.appendOp(a2.room, a2.peer, OP);
        assert.equal(a2.of('ops').length, 0);
        assert.equal(a.of('ops').length, 0);
        rooms.requestReplay(a2.room, a2.peer, 0);
        assert.deepEqual(entries(a2), [{n: 1, p: peerId(1), d: OP}]);
    });

    test('away peers receive nothing and the others are not affected', () => {
        const rooms = makeRooms();
        const a = admitLive(rooms, 1);
        const b = admitLive(rooms, 2);
        rooms.away(b.room, b.peer, T0);
        rooms.appendOp(a.room, a.peer, OP);
        assert.equal(entries(a).length, 1);
        assert.equal(b.of('ops').length, 0);
    });
});

describe('replay and gap', () => {
    test('replay from the current seq (or later) answers replayed only', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        rooms.requestReplay(a.room, a.peer, 0);
        assert.deepEqual(a.raw.slice(1).map((frame) => JSON.parse(frame).t), ['replayed']);
        rooms.appendOp(a.room, a.peer, OP);
        rooms.requestReplay(a.room, a.peer, 1);
        rooms.requestReplay(a.room, a.peer, 99);
        assert.deepEqual(a.of('replayed'), [{t: 'replayed', seq: 0}, {t: 'replayed', seq: 1}, {t: 'replayed', seq: 1}]);
        assert.equal(a.of('ops').filter((frame) => frame.r === 1).length, 0);
    });

    test('replay sends exactly the ops after from, in order, then replayed', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        for (let i = 1; i <= 10; i++) {
            rooms.appendOp(a.room, a.peer, opAt(i));
        }
        rooms.requestReplay(a.room, a.peer, 6);
        assert.deepEqual(entries(a).map((entry) => entry.n), [7, 8, 9, 10]);
        assert.deepEqual(entries(a).map((entry) => entry.d), [opAt(7), opAt(8), opAt(9), opAt(10)]);
        assert.deepEqual(a.of('replayed'), [{t: 'replayed', seq: 10}]);
        assert.equal(JSON.parse(a.raw.at(-1)).t, 'replayed');
    });

    test('the ring keeps at most 50 000 ops; replay of an evicted op answers gap', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        for (let i = 1; i <= RING_MAX_OPS + 5; i++) {
            rooms.appendOp(a.room, a.peer, opAt(i));
        }
        assert.equal(RING_MAX_OPS, 50000);
        assert.equal(Rooms.ringSize(a.room), RING_MAX_OPS);
        assert.equal(a.room.ring.first, 6);
        assert.equal(a.room.seq, RING_MAX_OPS + 5);

        rooms.requestReplay(a.room, a.peer, 4);
        assert.deepEqual(a.of('gap'), [{t: 'gap', from: 4, first: 6}]);
        assert.equal(a.of('replayed').length, 0);
        assert.equal(a.peer.live, false);

        // from + 1 = first is still held: a full replay in frames of at most 512 KB.
        rooms.requestReplay(a.room, a.peer, 5);
        const frames = a.raw.filter((frame) => frame.startsWith('{"t":"ops","r":1,'));
        assert.ok(frames.length > 1);
        for (const frame of frames) {
            assert.ok(Buffer.byteLength(frame) <= MAX_REPLAY_FRAME, String(Buffer.byteLength(frame)));
        }
        const ns = entries(a).map((entry) => entry.n);
        assert.equal(ns.length, RING_MAX_OPS);
        assert.equal(ns[0], 6);
        assert.ok(ns.every((n, index) => n === 6 + index));
        assert.deepEqual(a.of('replayed'), [{t: 'replayed', seq: RING_MAX_OPS + 5}]);
        assert.equal(a.peer.live, true);
    });

    test('the ring keeps at most 16 MB of entries, dropping the oldest', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        const big = 'x'.repeat(1000);
        const count = Math.ceil(RING_MAX_BYTES / 1000) + 100;
        for (let i = 0; i < count; i++) {
            rooms.appendOp(a.room, a.peer, big);
        }
        const ring = a.room.ring;
        assert.ok(ring.bytes <= RING_MAX_BYTES);
        assert.ok(ring.bytes > RING_MAX_BYTES - 2000);
        assert.ok(ring.first > 100);
        assert.equal(ring.first + Rooms.ringSize(a.room), a.room.seq + 1);
        const held = ring.items.slice(ring.start).reduce((sum, entry) => sum + entry.length, 0);
        assert.equal(held, ring.bytes);
    });

    test('an empty ring answers gap with first = seq + 1', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        for (let i = 1; i <= 3; i++) {
            rooms.appendOp(a.room, a.peer, opAt(i));
        }
        for (let i = 0; i < 3; i++) {
            Rooms.dropOldest(a.room);
        }
        assert.equal(Rooms.ringSize(a.room), 0);
        rooms.requestReplay(a.room, a.peer, 0);
        assert.deepEqual(a.of('gap'), [{t: 'gap', from: 0, first: 4}]);
    });

    test('a replay waits while the session buffer is full and the tick continues it', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        for (let i = 1; i <= 5; i++) {
            rooms.appendOp(a.room, a.peer, opAt(i));
        }
        a.bufferedAmount = SKIP_BUFFERED + 1;
        rooms.requestReplay(a.room, a.peer, 0);
        assert.equal(a.of('ops').length, 0);
        assert.equal(a.of('replayed').length, 0);
        // Ops sequenced meanwhile are part of the same replay, not sent live.
        rooms.appendOp(a.room, a.peer, opAt(6));
        assert.equal(a.of('ops').length, 0);
        rooms.tick(T0 + 10);
        assert.equal(a.of('ops').length, 0);
        a.bufferedAmount = 0;
        rooms.tick(T0 + 20);
        assert.deepEqual(entries(a).map((entry) => entry.n), [1, 2, 3, 4, 5, 6]);
        assert.deepEqual(a.of('replayed'), [{t: 'replayed', seq: 6}]);
    });

    test('ops evicted while a replay waits end it with gap', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        rooms.appendOp(a.room, a.peer, opAt(1));
        a.bufferedAmount = SKIP_BUFFERED + 1;
        rooms.requestReplay(a.room, a.peer, 0);
        for (let i = 2; i <= RING_MAX_OPS + 2; i++) {
            rooms.appendOp(a.room, a.peer, opAt(i));
        }
        a.bufferedAmount = 0;
        rooms.tick(T0 + 10);
        assert.deepEqual(a.of('gap'), [{t: 'gap', from: 0, first: 3}]);
        assert.equal(a.of('ops').length, 0);
    });

    test('a new replay replaces the one in progress', () => {
        const rooms = makeRooms();
        const a = admit(rooms, 1);
        for (let i = 1; i <= 4; i++) {
            rooms.appendOp(a.room, a.peer, opAt(i));
        }
        a.bufferedAmount = SKIP_BUFFERED + 1;
        rooms.requestReplay(a.room, a.peer, 0);
        a.bufferedAmount = 0;
        rooms.requestReplay(a.room, a.peer, 2);
        assert.deepEqual(entries(a).map((entry) => entry.n), [3, 4]);
        rooms.tick(T0 + 10);
        assert.deepEqual(a.of('replayed'), [{t: 'replayed', seq: 4}]);
    });
});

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
    deliver(ws, {t: 'hello', token: makeToken({sub: peerId(n)}, {now: seconds(now)})});
    assert.equal(ws.sent[0].t, 'welcome');
    return {session, ws};
};

/**
 * Send a frame to a fake socket.
 *
 * @param {Object} ws
 * @param {Object|string} frame
 */
const deliver = (ws, frame) => ws.emit('message', Buffer.from(typeof frame === 'string' ? frame : JSON.stringify(frame)), false);

/**
 * Frames of one type sent to a fake socket.
 *
 * @param {Object} ws
 * @param {string} t
 * @returns {Object[]}
 */
const sent = (ws, t) => ws.sent.filter((frame) => frame.t === t);

describe('session', () => {
    test('op frames are shape-checked, stamped with the sender peer id and echoed to the sender', () => {
        const rooms = makeRooms();
        const a = joined(rooms, 1, T0);
        const b = joined(rooms, 2, T0);
        deliver(a.ws, {t: 'replay', from: 0});
        deliver(b.ws, {t: 'replay', from: 0});
        deliver(a.ws, {t: 'op', d: '{"k":"add","a":"u99","s":1,"i":1,"p":[0,0,0],"r":0.02,"st":0.5}', p: peerId(9)});
        const expected = {t: 'ops', ops: [{n: 1, p: peerId(1), d: OP}]};
        assert.deepEqual(sent(a.ws, 'ops'), [expected]);
        assert.deepEqual(sent(b.ws, 'ops'), [expected]);
    });

    test('malformed ops are not sequenced and count as malformed frames', () => {
        const rooms = makeRooms();
        const a = joined(rooms, 1, T0);
        deliver(a.ws, {t: 'op', d: '{"k":"erase"}'});
        deliver(a.ws, {t: 'op', d: JSON.stringify({k: 'save', i: 1, pad: 'x'.repeat(1900)}).slice(0, 1024)});
        deliver(a.ws, JSON.stringify({t: 'op', d: opAt(1), pad: 'x'.repeat(2100)}));
        assert.equal(a.session.room.seq, 0);
        assert.equal(a.session.malformed, 3);
        for (let i = 3; i < 20; i++) {
            deliver(a.ws, {t: 'op', d: 'nope'});
        }
        assert.deepEqual(a.ws.sent.at(-1), {t: 'error', code: 'protocol'});
        assert.equal(a.ws.closedWith, 4000);
    });

    test('an op before hello closes with 4000', () => {
        const rooms = makeRooms();
        const ws = fakeSocket();
        const config = {secret: SECRET, issuers: [ISSUER]};
        new Session(ws, {config, rooms, log: createLog('error', () => undefined), now: () => T0});
        deliver(ws, {t: 'op', d: OP});
        assert.equal(ws.closedWith, 4000);
        assert.equal(rooms.counts().rooms, 0);
    });

    test('ops are limited to 60/s with a burst of 120; extra ops get error ratelimited', () => {
        assert.deepEqual({...LIMITS.op}, {rate: 60, burst: 120});
        const rooms = makeRooms();
        const a = joined(rooms, 1, T0);
        deliver(a.ws, {t: 'replay', from: 0});
        for (let i = 1; i <= 130; i++) {
            deliver(a.ws, {t: 'op', d: opAt(i)});
        }
        assert.equal(a.session.room.seq, 120);
        assert.equal(sent(a.ws, 'error').filter((frame) => frame.code === 'ratelimited').length, 10);
        assert.equal(a.ws.closedWith, null);
        // Ops do not use up the all-frames bucket: a ping is still answered.
        deliver(a.ws, {t: 'ping', n: 3});
        assert.deepEqual(sent(a.ws, 'pong'), [{t: 'pong', n: 3}]);
    });

    test('the op bucket refills at 60 per second', () => {
        let now = T0;
        const rooms = makeRooms();
        const ws = fakeSocket();
        const config = {secret: SECRET, issuers: [ISSUER]};
        const session = new Session(ws, {config, rooms, log: createLog('error', () => undefined), now: () => now});
        deliver(ws, {t: 'hello', token: makeToken({sub: peerId(1)}, {now: seconds(now)})});
        for (let i = 1; i <= 120; i++) {
            deliver(ws, {t: 'op', d: opAt(i)});
        }
        assert.equal(session.room.seq, 120);
        now += 500;
        for (let i = 121; i <= 160; i++) {
            deliver(ws, {t: 'op', d: opAt(i)});
        }
        assert.equal(session.room.seq, 150);
    });

    test('an op flood beyond the abuse limit closes with 4429', () => {
        const rooms = makeRooms();
        const a = joined(rooms, 1, T0);
        for (let i = 1; i <= LIMITS.op.burst + 400; i++) {
            deliver(a.ws, {t: 'op', d: opAt(i)});
        }
        assert.equal(a.ws.closedWith, null);
        deliver(a.ws, {t: 'op', d: opAt(1)});
        assert.equal(a.ws.closedWith, 4429);
        assert.deepEqual(a.ws.sent.at(-1), {t: 'error', code: 'ratelimited'});
    });

    test('replay requests are limited too', () => {
        const rooms = makeRooms();
        const a = joined(rooms, 1, T0);
        for (let i = 0; i < LIMITS.replay.burst + 1; i++) {
            deliver(a.ws, {t: 'replay', from: 0});
        }
        assert.equal(sent(a.ws, 'replayed').length, LIMITS.replay.burst);
        assert.deepEqual(a.ws.sent.at(-1), {t: 'error', code: 'ratelimited'});
    });
});

describe('end to end', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('epoch in welcome, live ops to everyone, late-joiner replay, new epoch after the room emptied', async () => {
        const room = roomId(77);
        const a = await joinAs(server, {sub: peerId(201), name: 'Ann', room});
        assert.match(a.welcome.sculpt.epoch, /^[0-9a-f]{16}$/);
        assert.equal(a.welcome.sculpt.seq, 0);
        const b = await joinAs(server, {sub: peerId(202), name: 'Ben', room});
        assert.deepEqual(b.welcome.sculpt, a.welcome.sculpt);
        await a.client.next('join');
        a.client.send({t: 'replay', from: 0});
        b.client.send({t: 'replay', from: 0});
        assert.deepEqual(await a.client.next('replayed'), {t: 'replayed', seq: 0});
        assert.deepEqual(await b.client.next('replayed'), {t: 'replayed', seq: 0});

        a.client.send({t: 'op', d: OP});
        const entry = {n: 1, p: peerId(201), d: OP};
        assert.deepEqual(await a.client.next('ops'), {t: 'ops', ops: [entry]});
        assert.deepEqual(await b.client.next('ops'), {t: 'ops', ops: [entry]});
        b.client.send({t: 'op', d: opAt(4)});
        const second = {n: 2, p: peerId(202), d: opAt(4)};
        assert.deepEqual(await a.client.next('ops'), {t: 'ops', ops: [second]});
        assert.deepEqual(await b.client.next('ops'), {t: 'ops', ops: [second]});

        const c = await joinAs(server, {sub: peerId(203), name: 'Cai', room});
        assert.deepEqual(c.welcome.sculpt, {epoch: a.welcome.sculpt.epoch, seq: 2});
        c.client.send({t: 'replay', from: 1});
        assert.deepEqual(await c.client.next('ops'), {t: 'ops', r: 1, ops: [second]});
        assert.deepEqual(await c.client.next('replayed'), {t: 'replayed', seq: 2});

        for (const client of [a.client, b.client, c.client]) {
            client.send({t: 'leave'});
            assert.equal((await client.closed).code, 1000);
        }
        const d = await joinAs(server, {sub: peerId(204), name: 'Dee', room});
        assert.equal(d.welcome.sculpt.seq, 0);
        assert.match(d.welcome.sculpt.epoch, /^[0-9a-f]{16}$/);
        assert.notEqual(d.welcome.sculpt.epoch, a.welcome.sculpt.epoch);
        d.client.send({t: 'replay', from: 5});
        assert.deepEqual(await d.client.next('replayed'), {t: 'replayed', seq: 0});
        d.client.close();
    });

    test('a vrroom client that never replays receives no ops', async () => {
        const room = roomId(78);
        const a = await joinAs(server, {sub: peerId(211), room});
        const b = await joinAs(server, {sub: peerId(212), room});
        a.client.send({t: 'replay', from: 0});
        await a.client.next('replayed');
        a.client.send({t: 'op', d: OP});
        await a.client.next('ops');
        assert.equal(await b.client.none('ops', 200), true);
        a.client.close();
        b.client.close();
    });
});
