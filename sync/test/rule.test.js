// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: house rules' let-throughs (feature rule1), opt-in per session (join claim rules: true). A
// let-through goes only to the one person it names, in the sender's room, and only from a session that asked for
// rule1. A token without the claim (an older Moodle plugin, which accepts at most 16 features) still gets the 16
// features of before.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decode, encode} from '../src/codec.js';
import {createLog} from '../src/log.js';
import {FEATURES, PRESENT_FEATURE, RULE_FEATURE} from '../src/protocol.js';
import {Rooms} from '../src/rooms.js';
import {Session} from '../src/session.js';
import {ISSUER, SECRET, fakeSocket, makeToken, peerId, roomId, seconds} from './helpers.js';

/** The features an older plugin (0.2.4 and before: at most 16) is given. */
const SIXTEEN = ['hands1', 'seats1', 'slides1', 'actors1', 'exhibit1', 'floor1', 'dance1', 'goal1', 'world1', 'fly1',
    'poke1', 'follow1', 'message1', 'moderate1', 'onetoone1', 'group1'];

const makeRooms = () => new Rooms({maxRoomPeers: 50, maxRooms: 10, graceMs: 10000, poseHz: 15});

/**
 * A Session on a fake socket that says hello as peer n.
 *
 * @param {Rooms} rooms
 * @param {number} n Peer number.
 * @param {{now: number}} clock
 * @param {Object} [claims] Token claim overrides (undefined leaves a claim out).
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
const letThrough = (to, n = 1) => encode('state', {t: 'r', do: 'clear', to, r: ['gate'], n});

test('an older plugin (no rules or receipts claim) still gets exactly the 16 features of before', () => {
    assert.deepEqual([...FEATURES], SIXTEEN);
    const clock = {now: Date.now()};
    const old = hello(makeRooms(), 1, clock);
    assert.equal(old.ws.sent[0].t, 'welcome');
    assert.deepEqual(old.ws.sent[0].features, SIXTEEN);
    assert.equal(old.ws.closedWith, null);
});

test('rule1 is announced only to a session that asked for it, beside present1 when both are asked', () => {
    const clock = {now: Date.now()};
    const rooms = makeRooms();
    assert.deepEqual(hello(rooms, 1, clock, {rules: true}).ws.sent[0].features, [...SIXTEEN, RULE_FEATURE]);
    assert.deepEqual(hello(rooms, 2, clock, {rules: true, receipts: true}).ws.sent[0].features,
        [...SIXTEEN, PRESENT_FEATURE, RULE_FEATURE]);
    assert.deepEqual(hello(rooms, 3, clock, {rules: 'yes'}).ws.sent[0].features, SIXTEEN, 'anything but true is false');
    assert.ok(!FEATURES.includes(RULE_FEATURE), 'never a global feature');
});

test('a let-through goes only to the person it names, in the same room, and only from a session that asked for rule1', () => {
    const clock = {now: Date.now()};
    const rooms = makeRooms();
    const a = hello(rooms, 1, clock, {rules: true});
    const b = hello(rooms, 2, clock, {rules: true});
    const c = hello(rooms, 3, clock, {rules: true});
    const elsewhere = hello(rooms, 4, clock, {rules: true, room: roomId(2)});
    const old = hello(rooms, 5, clock);
    for (const s of [a, b, c, elsewhere, old]) {
        assert.equal(s.ws.sent[0].t, 'welcome');
    }
    const before = (ws) => states(ws).length;
    const counts = [b, c, elsewhere, old, a].map((s) => before(s.ws));

    deliver(a.ws, {t: 'state', d: letThrough(peerId(2)), to: peerId(2)});
    const got = states(b.ws).slice(counts[0]);
    assert.equal(got.length, 1);
    assert.equal(got[0].p, peerId(1));
    assert.deepEqual(decode('state', got[0].d), {t: 'r', do: 'clear', to: peerId(2), r: ['gate'], n: 1});

    // Never broadcast: no address, an address other than its own, someone in another room.
    deliver(a.ws, {t: 'state', d: letThrough(peerId(2), 2)});
    deliver(a.ws, {t: 'state', d: letThrough(peerId(2), 3), to: peerId(3)});
    deliver(a.ws, {t: 'state', d: letThrough(peerId(4), 4), to: peerId(4)});
    // From a session that did not ask for rule1 (an older client): dropped.
    deliver(old.ws, {t: 'state', d: letThrough(peerId(2), 5), to: peerId(2)});

    assert.equal(states(b.ws).length - counts[0], 1);
    assert.equal(states(c.ws).length - counts[1], 0);
    assert.equal(states(elsewhere.ws).length - counts[2], 0);
    assert.equal(states(old.ws).length - counts[3], 0);
    for (const s of [a, b, c, old]) {
        assert.equal(s.ws.closedWith, null, 'nothing here is malformed');
    }
});
