// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: someone helping carry a heavy thing (the state's hc, the piece their hands are on, mod_vrroom's
// heavy carrying) survives the companion: without it the holder in a companion room never sees a helper and the
// piece never moves. The server never trusts it.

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

test('hc, a body key (a piece of a set too), goes through the codec; anything else is left out', () => {
    for (const hc of ['log', 'logs#2', 'crate_big-1#12345']) {
        assert.equal(decode('state', encode('state', state({hc}))).hc, hc, hc);
    }
    for (const hc of [undefined, '', 'x'.repeat(65), 'logs#', 'logs#123456', 'logs#a', 'a b', 'a/b', 3, null, ['logs']]) {
        const decoded = decode('state', encode('state', state({hc: hc})));
        assert.ok(decoded, String(hc));
        assert.equal('hc' in decoded, false, String(hc));
    }
});

describe('a helper through a companion room', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('the holder gets hc with the helper\'s state', async () => {
        const helper = await joinAs(server, {sub: peerId(61), name: 'Tama', room: roomId(61)});
        const holder = await joinAs(server, {sub: peerId(62), name: 'Aroha', room: roomId(61)});
        await helper.client.next('join');
        helper.client.send({t: 'state', d: encode('state', state({hc: 'logs#2'}))});
        const relayed = await holder.client.next('state');
        assert.equal(relayed.p, peerId(61));
        assert.equal(decode('state', relayed.d).hc, 'logs#2');
    });
});
