// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the pointer's point pt of poses ("pointer1", mod_vrroom rods stage 3) survives the companion, so a
// companion room does not silently drop the pointers of desktop and phone people.

import assert from 'node:assert/strict';
import {after, before, describe, test} from 'node:test';
import {decode, encode} from '../src/codec.js';
import {joinAs, peerId, roomId, startServer} from './helpers.js';

/**
 * A pose message with overrides.
 *
 * @param {Object} overrides
 * @returns {Object}
 */
const pose = (overrides = {}) => Object.assign({
    t: 'p', q: 7, ts: 1000, sc: 'scene1', m: '3d', h: [0, 1.2, 0, 0, 0, 0, 1], l: null, r: null,
}, overrides);

test('a screen person\'s point goes through the codec, rounded to the millimetre', () => {
    assert.deepEqual(decode('pose', encode('pose', pose({pt: [0.12345, 0.7249, -0.3]}))).pt, [0.123, 0.725, -0.3]);
});

test('no point, a bad one or a headset\'s is left out, and the pose still counts', () => {
    for (const extra of [{}, {pt: [1, 2]}, {pt: [1, 2, 2000]}, {pt: 'x'},
        {m: 'vr', l: [0.2, 1, -0.3, 0, 0, 0, 1], pt: [0, 0.7, 0]}]) {
        const decoded = decode('pose', encode('pose', pose(extra)));
        assert.ok(decoded, JSON.stringify(extra));
        assert.equal('pt' in decoded, false, JSON.stringify(extra));
    }
});

describe('the pointer through a companion room', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('the other person gets the point with the pose', async () => {
        const a = await joinAs(server, {sub: peerId(31), name: 'Aroha', room: roomId(31)});
        const b = await joinAs(server, {sub: peerId(32), name: 'Tama', room: roomId(31)});
        await a.client.next('join');
        a.client.send({t: 'pose', d: encode('pose', pose({pt: [0.1, 0.72, -0.4]}))});
        const poses = await b.client.next('poses');
        const [from, data] = poses.b[0];
        assert.equal(from, peerId(31));
        assert.deepEqual(decode('pose', data).pt, [0.1, 0.72, -0.4]);
    });
});
