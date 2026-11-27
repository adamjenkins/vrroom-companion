// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the seats1 seat key s of poses (codec rules).

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decode, encode, MAX_SEAT} from '../src/codec.js';
import {FEATURES} from '../src/protocol.js';

/**
 * A pose message with overrides.
 *
 * @param {Object} overrides
 * @returns {Object}
 */
const pose = (overrides = {}) => Object.assign({
    t: 'p', q: 5, ts: 1000, sc: 'scene1', m: '3d', h: [0, 1.6, 0, 0, 0, 0, 1], l: null, r: null,
}, overrides);

test('the server announces seats1, and a seat number 1..400 is relayed', () => {
    assert.ok(FEATURES.includes('seats1'));
    assert.equal(MAX_SEAT, 400);
    assert.equal(decode('pose', encode('pose', pose({s: 1}))).s, 1);
    assert.equal(decode('pose', encode('pose', pose({s: 400}))).s, 400);
});

test('no seat, 0 or a bad seat is left out, and the pose still counts', () => {
    for (const s of [undefined, 0, 401, -1, 2.5, '3', null]) {
        const decoded = decode('pose', encode('pose', pose({s: s})));
        assert.ok(decoded, String(s));
        assert.equal('s' in decoded, false, String(s));
    }
});
