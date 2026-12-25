// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the person menu — who follows whom (follow1), addressed messages (message1), teacher actions
// (moderate1: only from a peer whose token says moderate; mute enforced through LiveKit, remove with 4412 and a ban
// until the room empties; teachers mute teachers only with teachermute, never remove them) and one-to-one talk
// (onetoone1: addressed requests, ot in the state, both off with the claim onetoone false).

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decode, encode} from '../src/codec.js';
import {verify} from '../src/jwt.js';
import {createLog} from '../src/log.js';
import {CLOSE, FEATURES} from '../src/protocol.js';
import {LIMITS} from '../src/ratelimit.js';
import {MUTE_REAPPLY_MS, REMOVE_REAPPLY_MS, Rooms} from '../src/rooms.js';
import {Session} from '../src/session.js';
import {ISSUER, SECRET, fakeSocket, makeToken, peerId, roomId, seconds} from './helpers.js';

/**
 * A LiveKit admin client that records calls.
 *
 * @returns {{enabled: boolean, calls: Array, removeParticipant: Function, setCanPublish: Function}}
 */
const fakeLiveKit = () => {
    const calls = [];
    return {
        enabled: true,
        calls,
        removeParticipant: async (room, identity) => {
            calls.push(['remove', room, identity]);
        },
        setCanPublish: async (room, identity, can) => {
            calls.push(['publish', room, identity, can]);
        },
    };
};

/**
 * Rooms with a recording LiveKit client.
 *
 * @returns {Rooms}
 */
const makeRooms = () => new Rooms({maxRoomPeers: 50, maxRooms: 10, graceMs: 10000, poseHz: 15, livekit: fakeLiveKit()});

/**
 * A Session on a fake socket that says hello; joined unless refused.
 *
 * @param {Rooms} rooms
 * @param {number} n Peer number.
 * @param {{now: number}} clock
 * @param {Object} [claims] Token claim overrides.
 * @returns {{session: Session, ws: Object}}
 */
const hello = (rooms, n, clock, claims = {}) => {
    const ws = fakeSocket();
    const session = new Session(ws, {config: {secret: SECRET, issuers: [ISSUER]}, rooms,
        log: createLog('error', () => undefined), now: () => clock.now});
    ws.emit('message', Buffer.from(JSON.stringify({t: 'hello', token: makeToken(Object.assign({sub: peerId(n)}, claims),
        {now: seconds(clock.now)})})), false);
    return {session, ws};
};

const deliver = (ws, frame) => ws.emit('message', Buffer.from(JSON.stringify(frame)), false);
const states = (ws) => ws.sent.filter((frame) => frame.t === 'state');
const message = (to, x = 'Can you hear me?', n = 1) => encode('state', {t: 'm', to, x, n});
const action = (fields) => encode('state', Object.assign({t: 'x', n: 1}, fields));

/**
 * A room with a teacher (1, moderate) and two students (2, 3).
 *
 * @returns {{rooms: Rooms, clock: Object, t: Object, a: Object, b: Object, calls: Array}}
 */
const classroom = () => {
    const clock = {now: Date.now()};
    const rooms = makeRooms();
    const t = hello(rooms, 1, clock, {moderate: true});
    const a = hello(rooms, 2, clock);
    const b = hello(rooms, 3, clock);
    for (const s of [t, a, b]) {
        assert.equal(s.ws.sent[0].t, 'welcome');
    }
    return {rooms, clock, t, a, b, calls: rooms.livekit.calls};
};

test('the server announces follow1, message1, moderate1 and onetoone1, with their limits and the close code 4412', () => {
    for (const name of ['follow1', 'message1', 'moderate1', 'onetoone1']) {
        assert.ok(FEATURES.includes(name), name);
    }
    assert.deepEqual({...LIMITS.message}, {rate: 1, burst: 3});
    assert.deepEqual({...LIMITS.moderate}, {rate: 2, burst: 5});
    assert.deepEqual({...LIMITS.onetoone}, {rate: 1, burst: 3});
    assert.equal(CLOSE.REMOVED, 4412);
    assert.equal(MUTE_REAPPLY_MS, 10000);
});

test('only a token with moderate: true makes a moderator, and peer info says so', () => {
    const now = seconds();
    const opts = {purpose: 'join', issuers: [ISSUER], now};
    assert.equal(verify(makeToken({moderate: true}, {now}), SECRET, opts).claims.moderate, true);
    for (const moderate of [undefined, false, 'true', 1]) {
        assert.equal(verify(makeToken({moderate}, {now}), SECRET, opts).claims.moderate, false, String(moderate));
    }
    const plain = verify(makeToken({}, {now}), SECRET, opts).claims;
    assert.equal(plain.teachermute, false);
    assert.equal(plain.onetoone, true, 'an older token allows one-to-one talk (the default)');
    const set = verify(makeToken({teachermute: true, onetoone: false}, {now}), SECRET, opts).claims;
    assert.equal(set.teachermute, true);
    assert.equal(set.onetoone, false);
    const {t, a} = classroom();
    const welcome = a.ws.sent[0];
    assert.deepEqual(welcome.peers.find((p) => p.p === peerId(1)).moderate, true);
    assert.equal(Object.hasOwn(welcome.self, 'moderate'), false);
    const joined = t.ws.sent.filter((frame) => frame.t === 'join').map((frame) => frame.peer);
    assert.ok(joined.length === 2 && joined.every((peer) => !Object.hasOwn(peer, 'moderate')));
});

test('who follows whom (fl, nf) travels in the plain state', () => {
    const {a, b} = classroom();
    const nf = [peerId(1), peerId(3)];
    deliver(a.ws, {t: 'state', d: encode('state', {t: 's', m: '3d', sc: 'scene1', mic: 'off', fl: peerId(1), nf})});
    const got = decode('state', states(b.ws)[0].d);
    assert.equal(got.fl, peerId(1));
    assert.deepEqual(got.nf, nf);
});

test('a message goes only to the person it names in the same room, at most 3 at once and 1 a second', () => {
    const {rooms, clock, t, a, b} = classroom();
    const other = hello(rooms, 9, clock, {room: roomId(9)});
    deliver(a.ws, {t: 'state', d: message(peerId(3)), to: peerId(3)});
    assert.deepEqual(states(b.ws).map((frame) => [frame.p, decode('state', frame.d).x]), [[peerId(2), 'Can you hear me?']]);
    assert.equal(states(t.ws).length, 0);
    // Never broadcast: without an address, with an address other than its own, or to someone in another room.
    deliver(a.ws, {t: 'state', d: message(peerId(3))});
    deliver(a.ws, {t: 'state', d: message(peerId(3)), to: peerId(1)});
    deliver(a.ws, {t: 'state', d: message(peerId(9)), to: peerId(9)});
    assert.equal(states(b.ws).length, 1);
    assert.equal(states(t.ws).length, 0);
    assert.equal(states(other.ws).length, 0);
    // The bucket (burst 3) was used by the 4 above; a second later one more passes, the next does not.
    clock.now += 1000;
    deliver(a.ws, {t: 'state', d: message(peerId(3), 'one', 2), to: peerId(3)});
    deliver(a.ws, {t: 'state', d: message(peerId(3), 'two', 3), to: peerId(3)});
    assert.deepEqual(states(b.ws).map((frame) => decode('state', frame.d).x), ['Can you hear me?', 'one']);
    // A message is never stored as the sender's state.
    assert.equal(rooms.rooms.values().next().value.peers.get(peerId(2)).state, null);
    assert.equal(a.session.malformed, 0);
});

test('a teacher action from someone who may not moderate goes nowhere and does nothing', () => {
    const {t, a, b, calls} = classroom();
    deliver(a.ws, {t: 'state', d: action({do: 'mute', to: peerId(3)})});
    deliver(a.ws, {t: 'state', d: action({do: 'bring', sc: 'scene1', at: [1, 0, 2]})});
    assert.equal(states(t.ws).length + states(b.ws).length, 0);
    assert.deepEqual(calls, []);
});

test('a teacher brings everyone: the action reaches all the others', () => {
    const {t, a, b} = classroom();
    deliver(t.ws, {t: 'state', d: action({do: 'bring', sc: 'scene1', at: [1, 0, 2]})});
    for (const s of [a, b]) {
        assert.deepEqual(decode('state', states(s.ws)[0].d).at, [1, 0, 2]);
    }
    assert.equal(states(t.ws).length, 0);
});

test('mute stops the person publishing in LiveKit, again every 10 s, until unmute', () => {
    const {rooms, clock, t, a, b, calls} = classroom();
    deliver(t.ws, {t: 'state', d: action({do: 'mute', to: peerId(3)})});
    assert.equal(states(a.ws).length, 1);
    assert.equal(states(b.ws).length, 1, 'the muted person is told too');
    const room = roomId(1);
    assert.deepEqual(calls, [['publish', room, peerId(3), false]]);
    rooms.sweep(clock.now + MUTE_REAPPLY_MS);
    assert.deepEqual(calls.slice(-1), [['publish', room, peerId(3), false]]);
    // Reconnecting (perhaps with a fresh voice token) keeps the mute.
    const again = hello(rooms, 3, clock);
    assert.equal(again.ws.sent[0].t, 'welcome');
    assert.deepEqual(calls.slice(-1), [['publish', room, peerId(3), false]]);
    clock.now += 1000;
    deliver(t.ws, {t: 'state', d: action({do: 'unmute', to: peerId(3), n: 2})});
    assert.deepEqual(calls.slice(-1), [['publish', room, peerId(3), true]]);
    const count = calls.length;
    rooms.sweep(clock.now + 2 * MUTE_REAPPLY_MS);
    assert.equal(calls.length, count, 'no more mutes once unmuted');
});

test('a teacher never removes another teacher, and mutes one only when the activity allows it (teachermute)', () => {
    const {rooms, clock, t, a, calls} = classroom();
    const t2 = hello(rooms, 4, clock, {moderate: true});
    assert.equal(t2.ws.sent[0].t, 'welcome');
    // Without teachermute: neither mute nor remove of a teacher; nor of nobody, or of oneself (except unmute).
    for (const to of [peerId(4), peerId(77)]) {
        deliver(t.ws, {t: 'state', d: action({do: 'mute', to})});
        deliver(t.ws, {t: 'state', d: action({do: 'remove', to})});
    }
    deliver(t.ws, {t: 'state', d: action({do: 'remove', to: peerId(1)})});
    assert.equal(states(a.ws).length, 0);
    assert.deepEqual(calls, []);
    // A teacher whose token says teachermute may mute and unmute another teacher, but still not remove one.
    clock.now += 5000;
    const t3 = hello(rooms, 5, clock, {moderate: true, teachermute: true});
    deliver(t3.ws, {t: 'state', d: action({do: 'remove', to: peerId(4)})});
    assert.equal(t2.ws.closedWith, null);
    deliver(t3.ws, {t: 'state', d: action({do: 'mute', to: peerId(4), n: 2})});
    assert.deepEqual(calls, [['publish', roomId(1), peerId(4), false]]);
    // The muted teacher unmutes themselves.
    deliver(t2.ws, {t: 'state', d: action({do: 'unmute', to: peerId(4), n: 3})});
    assert.deepEqual(calls.slice(-1), [['publish', roomId(1), peerId(4), true]]);
    assert.equal(states(a.ws).length, 2, 'the mute and the self-unmute reached the room');
});

test('a muted student cannot unmute themselves, and nobody mutes themselves', () => {
    const {t, a, b, calls} = classroom();
    deliver(t.ws, {t: 'state', d: action({do: 'mute', to: peerId(3)})});
    // The student is not a moderator: their action goes nowhere.
    deliver(b.ws, {t: 'state', d: action({do: 'unmute', to: peerId(3), n: 2})});
    // A teacher's self-mute is not an action either.
    deliver(t.ws, {t: 'state', d: action({do: 'mute', to: peerId(1), n: 3})});
    assert.deepEqual(calls, [['publish', roomId(1), peerId(3), false]]);
    assert.equal(states(a.ws).length, 1);
});

test('a one-to-one talk request goes only to the person it names, at most 3 at once', () => {
    const {t, a, b} = classroom();
    const invite = (n) => encode('state', {t: 'o', do: 'invite', to: peerId(3), n});
    for (let n = 1; n <= 5; n++) {
        deliver(a.ws, {t: 'state', d: invite(n), to: peerId(3)});
    }
    deliver(a.ws, {t: 'state', d: invite(9)});
    assert.deepEqual(states(b.ws).map((frame) => decode('state', frame.d).n), [1, 2, 3]);
    assert.equal(states(t.ws).length, 0);
    // The talk partner (ot) travels in the plain state.
    deliver(b.ws, {t: 'state', d: encode('state', {t: 's', m: '3d', sc: 'scene1', mic: 'on', ot: peerId(2)})});
    assert.equal(decode('state', states(a.ws)[0].d).ot, peerId(2));
});

test('with one-to-one talk off (onetoone false), requests are dropped and ot is left out', () => {
    const clock = {now: Date.now()};
    const rooms = makeRooms();
    const a = hello(rooms, 2, clock, {onetoone: false});
    const b = hello(rooms, 3, clock, {onetoone: false});
    deliver(a.ws, {t: 'state', d: encode('state', {t: 'o', do: 'invite', to: peerId(3), n: 1}), to: peerId(3)});
    assert.equal(states(b.ws).length, 0);
    deliver(a.ws, {t: 'state', d: encode('state', {t: 's', m: '3d', sc: 'scene1', mic: 'on', ot: peerId(3)})});
    const got = decode('state', states(b.ws)[0].d);
    assert.equal(got.mic, 'on');
    assert.equal(Object.hasOwn(got, 'ot'), false);
    assert.equal(Object.hasOwn(JSON.parse(rooms.rooms.values().next().value.peers.get(peerId(2)).state), 'ot'), false);
});

test('remove closes the person with 4412, tells the others, and refuses them until the room empties', () => {
    const {rooms, clock, t, a, b, calls} = classroom();
    deliver(t.ws, {t: 'state', d: action({do: 'remove', to: peerId(3)})});
    assert.equal(b.ws.closedWith, CLOSE.REMOVED);
    assert.deepEqual(a.ws.sent.filter((frame) => frame.t === 'leave'), [{t: 'leave', p: peerId(3), r: 'removed'}]);
    assert.deepEqual(calls, [['remove', roomId(1), peerId(3)]]);
    // Coming back is refused with 4412, also after the grace time.
    clock.now += 60000;
    const back = hello(rooms, 3, clock);
    assert.equal(back.ws.closedWith, CLOSE.REMOVED);
    // Everyone leaves: the room is gone, and with it the ban.
    deliver(t.ws, {t: 'leave'});
    deliver(a.ws, {t: 'leave'});
    assert.equal(rooms.rooms.size, 0);
    const later = hello(rooms, 3, clock);
    assert.equal(later.ws.sent[0].t, 'welcome');
});

test('a removal is applied to the voice room again while it lasts, and only to the person removed', () => {
    const {rooms, clock, t, a, calls} = classroom();
    deliver(t.ws, {t: 'state', d: action({do: 'remove', to: peerId(3)})});
    // Someone who only lost their connection is waiting to come back: not touched.
    a.ws.emit('close');
    calls.length = 0;
    rooms.sweep(clock.now);
    rooms.sweep(clock.now + 1000);
    assert.deepEqual(calls, [['remove', roomId(1), peerId(3)]]);
    rooms.sweep(clock.now + REMOVE_REAPPLY_MS - 1);
    assert.equal(calls.length, 1);
    rooms.sweep(clock.now + REMOVE_REAPPLY_MS);
    assert.deepEqual(calls.slice(1).filter((call) => call[2] === peerId(3)), [['remove', roomId(1), peerId(3)]]);
    // The room empties: the removal ends with it.
    deliver(t.ws, {t: 'leave'});
    rooms.sweep(clock.now + 100 * REMOVE_REAPPLY_MS);
    calls.length = 0;
    rooms.sweep(clock.now + 200 * REMOVE_REAPPLY_MS);
    assert.deepEqual(calls, []);
});

test('a renewed token without moderate and present takes both away at once, and the others are told', () => {
    const clock = {now: Date.now()};
    const rooms = makeRooms();
    const t = hello(rooms, 1, clock, {moderate: true, present: true, teachermute: true});
    const a = hello(rooms, 2, clock);
    const b = hello(rooms, 3, clock);
    const renew = (claims) => {
        clock.now += 20000;
        deliver(t.ws, {t: 'auth', token: makeToken(Object.assign({sub: peerId(1)}, claims), {now: seconds(clock.now)})});
        assert.equal(t.ws.sent.at(-1).t, 'authok');
    };
    const joins = () => a.ws.sent.filter((frame) => frame.t === 'join' && frame.peer.p === peerId(1));
    renew({moderate: true, present: true});
    assert.equal(joins().length, 0, 'nothing changed, nothing said');
    renew({onetoone: false});
    deliver(t.ws, {t: 'state', d: action({do: 'remove', to: peerId(3)})});
    assert.equal(b.ws.closedWith, null, 'nobody is removed any more');
    assert.equal(states(a.ws).length, 0);
    assert.equal(joins().length, 1);
    assert.equal(Object.hasOwn(joins()[0].peer, 'moderate'), false);
    assert.equal(Object.hasOwn(joins()[0].peer, 'present'), false);
    const peer = rooms.rooms.values().next().value.peers.get(peerId(1));
    assert.deepEqual([peer.moderate, peer.present, peer.teachermute, peer.onetoone], [false, false, false, false]);
});

test('teacher actions are limited to 2 a second, burst 5', () => {
    const {t, a} = classroom();
    for (let n = 1; n <= 8; n++) {
        deliver(t.ws, {t: 'state', d: action({do: 'bring', sc: 'scene1', at: [n, 0, 0], n})});
    }
    assert.equal(states(a.ws).length, LIMITS.moderate.burst);
});

test('group1: the group talk orb someone is in (go) is relayed in the state; a bad id is left out', () => {
    assert.ok(FEATURES.includes('group1'));
    const {a, b} = classroom();
    deliver(b.ws, {t: 'state', d: encode('state', {t: 's', m: '3d', sc: 'scene1', mic: 'on', go: 'orb-2'})});
    assert.equal(decode('state', states(a.ws)[0].d).go, 'orb-2');
    deliver(b.ws, {t: 'state', d: encode('state', {t: 's', m: '3d', sc: 'scene1', mic: 'off', go: 'not an id!'})});
    assert.equal(Object.hasOwn(decode('state', states(a.ws)[1].d), 'go'), false);
});
