// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the exhibit1 key ex of states (the shared exhibit records, codec rules).

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decode, encode, MAX_EXHIBITS} from '../src/codec.js';
import {FEATURES} from '../src/protocol.js';

const state = (overrides = {}) => Object.assign({t: 's', m: '3d', sc: 'scene1', mic: 'off'}, overrides);
const record = (overrides = {}) => Object.assign({i: 'x-5b0e8f3c-1c2d-4e5f-8a9b-0c1d2e3f4a5b', n: 4, t: [1.25, 0.5, 1795850000000],
    l: 3, h: 2, m: 1}, overrides);

test('the server announces exhibit1, and three exhibit records fit beside a slide in a state', () => {
    assert.ok(FEATURES.includes('exhibit1'));
    const three = [record(), record({i: 'x-b', n: 9}), record({i: 'x-c', t: [0, 0, 0], h: -1, m: -1})];
    const text = encode('state', state({sl: {s: 'screen', p: 2}, ex: three}));
    assert.ok(text);
    assert.deepEqual(decode('state', text).ex, three);
});

test('bad exhibit records are left out and the state still counts', () => {
    for (const ex of [[record({i: 'bad id'})], [record({n: -1})], [record({t: [1, 99, 0]})], [record({t: [1, 1]})],
        [record({l: 256})], [record({h: 64})], [record({m: 20})], 'x', null]) {
        const decoded = decode('state', encode('state', state({ex: ex})));
        assert.ok(decoded);
        assert.equal('ex' in decoded, false, JSON.stringify(ex));
    }
    const many = Array.from({length: MAX_EXHIBITS + 2}, (v, i) => record({i: 'x-' + i}));
    assert.equal(decode('state', encode('state', state({ex: many}))).ex.length, MAX_EXHIBITS);
});

test('the cutting plane, explode and x-ray of slice 3 are relayed, and bad ones refuse the record', () => {
    const full = record({p: -0.05, a: 0.75, x: 1});
    assert.deepEqual(decode('state', encode('state', state({ex: [full]}))).ex[0], full);
    for (const bad of [{p: 99}, {a: 2}, {x: 300}]) {
        assert.equal('ex' in decode('state', encode('state', state({ex: [record(bad)]}))), false, JSON.stringify(bad));
    }
});

test('a raised hand and a presenter\'s floor record are relayed (floor1), and bad ones left out', () => {
    const s = decode('state', encode('state', state({hd: true, qa: {f: 'peer-b', q: 0, n: 3, lo: 'peer-c'}})));
    assert.equal(s.hd, true);
    assert.deepEqual(s.qa, {f: 'peer-b', q: 0, n: 3, lo: 'peer-c'});
    for (const bad of [{f: 'bad id', q: 0, n: 1}, {f: '', q: 2, n: 1}, {f: '', q: 0, n: -1}, 'x']) {
        const d = decode('state', encode('state', state({qa: bad})));
        assert.ok(d, JSON.stringify(bad));
        assert.equal('qa' in d, false, JSON.stringify(bad));
    }
    assert.equal('hd' in decode('state', encode('state', state({hd: 1}))), false);
});

test('a dance is relayed (dance1), and bad ones left out', () => {
    const s = decode('state', encode('state', state({dn: {m: 'macarena', s: 1764400000000, n: 2}})));
    assert.deepEqual(s.dn, {m: 'macarena', s: 1764400000000, n: 2});
    for (const bad of [{m: 'Bad Name', s: 1, n: 1}, {m: 'spin', s: -5, n: 1}, {m: 'spin', s: 1, n: -1}, {m: 'spin', n: 1}, 'x']) {
        const d = decode('state', encode('state', state({dn: bad})));
        assert.ok(d, JSON.stringify(bad));
        assert.equal('dn' in d, false, JSON.stringify(bad));
    }
});

test('a walk goal is relayed (goal1), rounded, and bad ones left out', () => {
    const s = decode('state', encode('state', state({wg: {x: 3.14159, z: -10.005}})));
    assert.deepEqual(s.wg, {x: 3.14, z: -10.01});
    for (const bad of [{x: 1}, {x: 'a', z: 1}, {x: 1, z: 20000}, 'x']) {
        const d = decode('state', encode('state', state({wg: bad})));
        assert.ok(d, JSON.stringify(bad));
        assert.equal('wg' in d, false, JSON.stringify(bad));
    }
});
