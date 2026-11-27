// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the slides1 slide key sl of states (codec rules).

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decode, encode, MAX_PAGE} from '../src/codec.js';
import {FEATURES} from '../src/protocol.js';

const state = (overrides = {}) => Object.assign({t: 's', m: '3d', sc: 'scene1', mic: 'off'}, overrides);

test('the server announces slides1, and a screen and page are relayed', () => {
    assert.ok(FEATURES.includes('slides1'));
    assert.deepEqual(decode('state', encode('state', state({sl: {s: 'screen', p: 4}}))).sl, {s: 'screen', p: 4});
    assert.equal(decode('state', encode('state', state({sl: {s: 'screen', p: MAX_PAGE}}))).sl.p, MAX_PAGE);
});

test('a bad slide is left out and the state still counts', () => {
    for (const sl of [{s: 'Screen!', p: 1}, {s: 'screen', p: 0}, {s: 'screen', p: 1.5}, {s: 'screen'}, 'x', null]) {
        const decoded = decode('state', encode('state', state({sl: sl})));
        assert.ok(decoded);
        assert.equal('sl' in decoded, false, JSON.stringify(sl));
    }
});
