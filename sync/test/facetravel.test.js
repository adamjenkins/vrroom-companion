// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: walking in the follow view, the body faces the way it goes (the state's ft, mod_vrroom's follow
// view facing) survives the companion: without it the others in a companion room see the avatar walk sideways.

import assert from 'node:assert/strict';
import {after, before, describe, test} from 'node:test';
import {decode, encode} from '../src/codec.js';
import {joinAs, peerId, roomId, startServer} from './helpers.js';

/**
 * A state message with overrides.
 *
 * @param {Object} overrides
 * @returns {Object}
 */
const state = (overrides = {}) => Object.assign({t: 's', m: '3d', sc: 'scene1', mic: 'off'}, overrides);

test('ft goes through the codec only as true; anything else is left out', () => {
    assert.equal(decode('state', encode('state', state({ft: true}))).ft, true);
    for (const ft of [undefined, false, 'true', 1, null, {}]) {
        const decoded = decode('state', encode('state', state({ft})));
        assert.ok(decoded, String(ft));
        assert.equal('ft' in decoded, false, String(ft));
    }
});

describe('facing the way one walks through a companion room', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('the others get ft with the walker\'s state', async () => {
        const walker = await joinAs(server, {sub: peerId(71), name: 'Tama', room: roomId(71)});
        const other = await joinAs(server, {sub: peerId(72), name: 'Aroha', room: roomId(71)});
        await walker.client.next('join');
        walker.client.send({t: 'state', d: encode('state', state({ft: true}))});
        const relayed = await other.client.next('state');
        assert.equal(relayed.p, peerId(71));
        assert.equal(decode('state', relayed.d).ft, true);
    });
});
