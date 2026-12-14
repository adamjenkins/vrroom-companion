// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the role a person holds (the state's rl, mod_vrroom's roles panel) survives the companion, so the
// others' pages in a companion room ask Moodle again when it changes, as on the mesh. The server never trusts it.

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

test('rl, a role id, goes through the codec; empty, too long, a bad character or not a string is left out', () => {
    assert.equal(decode('state', encode('state', state({rl: 'role-kaiako_1'}))).rl, 'role-kaiako_1');
    for (const rl of [undefined, '', 'x'.repeat(65), 'a b', 'kaiako<1>', 7, null, ['r']]) {
        const decoded = decode('state', encode('state', state({rl: rl})));
        assert.ok(decoded, String(rl));
        assert.equal('rl' in decoded, false, String(rl));
    }
});

describe('a held role through a companion room', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('the other person gets rl with the holder\'s state', async () => {
        const holder = await joinAs(server, {sub: peerId(51), name: 'Aroha', room: roomId(51)});
        const other = await joinAs(server, {sub: peerId(52), name: 'Tama', room: roomId(51)});
        await holder.client.next('join');
        holder.client.send({t: 'state', d: encode('state', state({rl: 'pilot'}))});
        const relayed = await other.client.next('state');
        assert.equal(relayed.p, peerId(51));
        assert.equal(decode('state', relayed.d).rl, 'pilot');
    });
});
