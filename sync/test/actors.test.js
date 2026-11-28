// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the actors1 key a of poses (the room's shared creatures, codec rules).

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decode, encode, MAX_ACTORS} from '../src/codec.js';
import {FEATURES} from '../src/protocol.js';

const pose = (overrides = {}) => Object.assign({t: 'p', q: 1, ts: 1, sc: 'scene1', m: '3d',
    h: [0, 1.6, 0, 0, 0, 0, 1], l: null, r: null}, overrides);

test('the server announces actors1, and six cats are relayed', () => {
    assert.ok(FEATURES.includes('actors1'));
    const six = Array.from({length: 6}, (v, i) => ['cat' + (i ? '-' + (i + 1) : ''), i, 0, i ? -i : 0, 90, 7]);
    assert.deepEqual(decode('pose', encode('pose', pose({a: six}))).a, six);
});

test('bad actors are left out and the pose still counts', () => {
    for (const a of [[['Bad Key', 0, 0, 0, 0, 0]], [['cat', 0, 0, 0, 500, 0]], 'x', null,
        Array.from({length: MAX_ACTORS + 1}, (v, i) => ['cat-' + i, 0, 0, 0, 0, 0])]) {
        const decoded = decode('pose', encode('pose', pose({a: a})));
        assert.ok(decoded);
        assert.equal('a' in decoded, false, JSON.stringify(a));
    }
});
