// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: how someone flies (fm, feature fly1) and the last poke they gave (pk, feature poke1), relayed
// in plain states within the codec's bounds; a new poke at most 4 a second.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decode, encode} from '../src/codec.js';
import {createLog} from '../src/log.js';
import {FEATURES} from '../src/protocol.js';
import {LIMITS} from '../src/ratelimit.js';
import {Rooms} from '../src/rooms.js';
import {Session} from '../src/session.js';
import {ISSUER, SECRET, fakeSocket, makeToken, peerId, seconds} from './helpers.js';

const state = (overrides = {}) => Object.assign({t: 's', m: '3d', sc: 'scene1', mic: 'off'}, overrides);
const poke = (overrides = {}) => Object.assign({p: peerId(2), at: [0.1, 1.5, -0.2], d: [0, 0, -1], s: 1796467284000,
    n: 1, b: 3}, overrides);

/**
 * A joined Session on a fake socket, with a clock the test moves.
 *
 * @param {Rooms} rooms
 * @param {number} n Peer number.
 * @param {{now: number}} clock ms
 * @returns {{session: Session, ws: Object}}
 */
const joined = (rooms, n, clock) => {
    const ws = fakeSocket();
    const session = new Session(ws, {config: {secret: SECRET, issuers: [ISSUER]}, rooms,
        log: createLog('error', () => undefined), now: () => clock.now});
    ws.emit('message', Buffer.from(JSON.stringify({t: 'hello', token: makeToken({sub: peerId(n)},
        {now: seconds(clock.now)})})), false);
    assert.equal(ws.sent[0].t, 'welcome');
    return {session, ws};
};

const deliver = (ws, frame) => ws.emit('message', Buffer.from(JSON.stringify(frame)), false);
const states = (ws) => ws.sent.filter((frame) => frame.t === 'state').map((frame) => JSON.parse(frame.d));

test('the server announces fly1 and poke1; a new poke has its own limit of 4 a second', () => {
    assert.ok(FEATURES.includes('fly1'));
    assert.ok(FEATURES.includes('poke1'));
    assert.deepEqual({...LIMITS.poke}, {rate: 4, burst: 4});
});

test('the codec keeps a fly mode and a poke within bounds and leaves out anything else', () => {
    const good = decode('state', encode('state', state({fm: 'noclip', pk: poke({at: [3, -3, 2.999]})})));
    assert.equal(good.fm, 'noclip');
    assert.deepEqual(good.pk, poke({at: [3, -3, 3]}));
    assert.deepEqual(decode('state', encode('state', state({pk: poke({p: 'c:cat-1'})}))).pk.p, 'c:cat-1');
    for (const fm of ['swim', '', 1, null]) {
        assert.equal(Object.hasOwn(decode('state', encode('state', state({fm}))), 'fm'), false, String(fm));
    }
    for (const pk of [poke({at: [3.01, 0, 0]}), poke({d: [0, 0, -1.5]}), poke({b: 10}), poke({b: -2}), poke({n: -1}),
        poke({n: 1.5}), poke({s: 0}), poke({p: 'not a peer!'}), poke({at: [0, 0]}), 'poke']) {
        assert.equal(Object.hasOwn(decode('state', encode('state', state({pk}))), 'pk'), false, JSON.stringify(pk));
    }
});

test('a fly mode and a poke are relayed to the others in the state', () => {
    const clock = {now: Date.now()};
    const rooms = new Rooms({maxRoomPeers: 50, maxRooms: 10, graceMs: 10000, poseHz: 15});
    const a = joined(rooms, 1, clock);
    const b = joined(rooms, 2, clock);
    deliver(a.ws, {t: 'state', d: encode('state', state({fm: 'fly', pk: poke()}))});
    const got = states(b.ws);
    assert.equal(got.length, 1);
    assert.equal(got[0].fm, 'fly');
    assert.deepEqual(got[0].pk, poke());
});

test('more than 4 new pokes a second are dropped; a state repeating the last poke is not a new one', () => {
    const clock = {now: Date.now()};
    const rooms = new Rooms({maxRoomPeers: 50, maxRooms: 10, graceMs: 10000, poseHz: 15});
    const a = joined(rooms, 1, clock);
    const b = joined(rooms, 2, clock);
    // 8 states in one instant (the state bucket's burst), each with a new poke: 4 get through.
    for (let n = 1; n <= LIMITS.state.burst; n++) {
        deliver(a.ws, {t: 'state', d: encode('state', state({pk: poke({n})}))});
    }
    assert.deepEqual(states(b.ws).map((s) => s.pk.n), [1, 2, 3, 4]);
    // A second later: the state bucket has 4 more; states repeating poke 4 pass without taking a poke.
    clock.now += 1000;
    for (let i = 0; i < 4; i++) {
        deliver(a.ws, {t: 'state', d: encode('state', state({mic: i % 2 ? 'on' : 'off', pk: poke({n: 4})}))});
    }
    assert.equal(states(b.ws).length, 8);
    // The poke bucket refilled meanwhile (4 a second): new pokes pass again.
    clock.now += 1000;
    deliver(a.ws, {t: 'state', d: encode('state', state({pk: poke({n: 9})}))});
    assert.deepEqual(states(b.ws).slice(-1).map((s) => s.pk.n), [9]);
    assert.equal(a.session.malformed, 0);
});
