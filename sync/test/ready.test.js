// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: a teacher previewing who is ready to drive the room (the state's rd, mod_vrroom's live/driver)
// survives the companion, so the browsers of a companion room hand the driving to the teacher as they do on the mesh.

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

test('rd true goes through the codec; false, absent or anything else is left out', () => {
    assert.equal(decode('state', encode('state', state({rd: true}))).rd, true);
    for (const rd of [undefined, false, 1, 'true', null]) {
        const decoded = decode('state', encode('state', state({rd: rd})));
        assert.ok(decoded, String(rd));
        assert.equal('rd' in decoded, false, String(rd));
    }
});

describe('ready to drive through a companion room', () => {
    let server;
    before(async () => {
        server = await startServer();
    });
    after(() => server.close());

    test('the other person gets rd with the teacher\'s state', async () => {
        const teacher = await joinAs(server, {sub: peerId(41), name: 'Kaiako', room: roomId(41), kind: 'preview'});
        const student = await joinAs(server, {sub: peerId(42), name: 'Tama', room: roomId(41)});
        await teacher.client.next('join');
        teacher.client.send({t: 'state', d: encode('state', state({rd: true}))});
        const relayed = await student.client.next('state');
        assert.equal(relayed.p, peerId(41));
        assert.equal(decode('state', relayed.d).rd, true);
    });
});
