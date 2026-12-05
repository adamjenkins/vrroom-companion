// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the hands1 gesture key g of poses (codec rules and relaying).

import assert from 'node:assert/strict';
import {after, before, describe, test} from 'node:test';
import {decode, encode, GESTURES, LIMITS} from '../src/codec.js';
import {FEATURES} from '../src/protocol.js';
import {joinAs, peerId, roomId, startServer} from './helpers.js';

/** A hand pose in grip space. */
const HAND = [0.25, 1.2, -0.3, 0, 0, 0, 1];

/**
 * A pose message with overrides.
 *
 * @param {Object} overrides
 * @returns {Object}
 */
const pose = (overrides = {}) => Object.assign({
    t: 'p', q: 5, ts: 1000, sc: 'scene1', m: 'vr', h: [0, 1.6, 0, 0, 0, 0, 1], l: HAND, r: HAND,
}, overrides);

test('the gesture codes are the agreed ones and the server announces hands1', () => {
    assert.deepEqual(GESTURES, {open: 0, point: 1, grip: 2, pinch: 3});
    assert.deepEqual(FEATURES, ['hands1', 'seats1', 'slides1', 'actors1', 'exhibit1', 'floor1', 'dance1', 'goal1', 'world1', 'fly1', 'poke1', 'follow1', 'message1', 'moderate1', 'onetoone1', 'group1']);
});

test('g is kept for an immersive pose with hands, after r, with amounts rounded and clamped', () => {
    const text = encode('pose', pose({g: [1, 0.456, 2, 1.7]}));
    const parsed = JSON.parse(text);
    assert.deepEqual(Object.keys(parsed), ['t', 'q', 'ts', 'sc', 'm', 'h', 'l', 'r', 'g']);
    assert.deepEqual(parsed.g, [1, 0.46, 2, 1]);
    assert.deepEqual(decode('pose', text).g, [1, 0.46, 2, 1]);
    assert.deepEqual(JSON.parse(encode('pose', pose({m: 'ar', g: [3, -2, 0, 0]}))).g, [3, 0, 0, 0]);
    assert.deepEqual(JSON.parse(encode('pose', pose({m: 'mr', g: [0, 0, 1, 0.005]}))).g, [0, 0, 1, 0.01]);
});

test('unknown gesture codes read as 0 (open), and an absent hand gets 0, 0', () => {
    assert.deepEqual(decode('pose', JSON.stringify(pose({g: [7, 0.5, 1.5, 0.5]}))).g, [0, 0.5, 0, 0.5]);
    assert.deepEqual(decode('pose', JSON.stringify(pose({g: [-1, 0.5, 'x', 0.5]}))).g, [0, 0.5, 0, 0.5]);
    assert.deepEqual(decode('pose', JSON.stringify(pose({l: null, g: [1, 0.9, 2, 0.8]}))).g, [0, 0, 2, 0.8]);
    assert.deepEqual(decode('pose', JSON.stringify(pose({r: null, g: [1, 0.9, 2, 0.8]}))).g, [1, 0.9, 0, 0]);
    assert.deepEqual(decode('pose', JSON.stringify(pose({g: [1, NaN, 2, null]}))).g, [1, 0, 2, 0]);
});

test('g is left out for desktop poses, for poses without hands and when it is not a list of four', () => {
    for (const message of [
        pose({m: '3d', g: [1, 1, 1, 1]}),
        pose({l: null, r: null, g: [1, 1, 1, 1]}),
        pose({g: [1, 1, 1]}),
        pose({g: 'point'}),
        pose({g: {l: 1}}),
        pose({g: null}),
    ]) {
        const decoded = decode('pose', JSON.stringify(message));
        assert.ok(decoded, 'a bad or unneeded g never makes the pose invalid');
        assert.equal(Object.hasOwn(decoded, 'g'), false);
    }
});

test('a pose without g is exactly as before (old clients)', () => {
    const decoded = decode('pose', JSON.stringify(pose()));
    assert.deepEqual(Object.keys(decoded), ['t', 'q', 'ts', 'sc', 'm', 'h', 'l', 'r']);
});

test('the largest pose with g stays within the pose limit', () => {
    const big = [-999.999, -999.999, -999.999, -0.1234, -0.5678, -0.1234, -0.7891];
    const text = encode('pose', pose({q: 2147483647, ts: Number.MAX_SAFE_INTEGER, sc: 'x'.repeat(36), h: big, l: big, r: big,
        g: [3, 0.99, 3, 0.99]}));
    assert.ok(text);
    assert.ok(Buffer.byteLength(text) <= LIMITS.pose);
});

describe('relaying', () => {
    let server;
    before(async () => {
        server = await startServer({VRROOM_SYNC_POSE_HZ: '30'});
    });
    after(() => server.close());

    test('welcome lists hands1, and another peer receives the gestures', async () => {
        const a = await joinAs(server, {sub: peerId(201), room: roomId(201)});
        const b = await joinAs(server, {sub: peerId(202), room: roomId(201)});
        assert.deepEqual(a.welcome.features, ['hands1', 'seats1', 'slides1', 'actors1', 'exhibit1', 'floor1', 'dance1', 'goal1', 'world1', 'fly1', 'poke1', 'follow1', 'message1', 'moderate1', 'onetoone1', 'group1']);
        a.client.send({t: 'pose', d: JSON.stringify(pose({q: 9, g: [1, 0.3, 2, 1], extra: 'dropped'}))});
        const frame = await b.client.next('poses');
        const [sender, text] = frame.b[0];
        assert.equal(sender, peerId(201));
        const relayed = JSON.parse(text);
        assert.deepEqual(relayed.g, [1, 0.3, 2, 1]);
        assert.equal(Object.hasOwn(relayed, 'extra'), false);
        a.client.close();
        b.client.close();
    });

    test('poses with a bad g are relayed without it and never close the session', async () => {
        const a = await joinAs(server, {sub: peerId(203), room: roomId(202)});
        const b = await joinAs(server, {sub: peerId(204), room: roomId(202)});
        for (let i = 0; i < 25; i++) {
            a.client.send({t: 'pose', d: JSON.stringify(pose({q: 10 + i, g: ['bad']}))});
        }
        const frame = await b.client.next('poses');
        assert.equal(Object.hasOwn(JSON.parse(frame.b[0][1]), 'g'), false);
        a.client.send({t: 'ping', n: 3});
        assert.deepEqual(await a.client.next('pong'), {t: 'pong', n: 3});
        a.client.close();
        b.client.close();
    });
});
