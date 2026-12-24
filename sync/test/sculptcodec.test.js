// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: sculpting extension — op shape check, op/replay client frames, ops/replayed/gap builders.

import {existsSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as Protocol from '../src/protocol.js';
import {MAX_OP_DATA, OP_KINDS, checkOp, isOpKind} from '../src/sculptcodec.js';
import {STATE, peerId} from './helpers.js';

const {parseClient} = Protocol;

/**
 * Parse a JSON value as a text frame.
 *
 * @param {*} value
 * @returns {*}
 */
const parse = (value) => parseClient(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)), false);

/** One well-formed op of every kind. */
const GOOD = Object.freeze({
    add: {k: 'add', s: 1, i: 1, p: [0.01, -0.02, 0.03], r: 0.02, st: 0.5},
    carve: {k: 'carve', s: 2, i: 2, p: [0, 0, 0], r: 0.004, st: 1},
    smooth: {k: 'smooth', s: 3, i: 3, p: [0.1, 0.1, 0.1], r: 0.08, st: 0},
    grab: {k: 'grab', s: 4, i: 4, p: [0, 0.05, 0], r: 0.03, st: 1, d: [0.001, 0, -0.002]},
    twist: {k: 'twist', s: 5, i: 5, p: [0, 0, 0], r: 0.05, st: 0.8, x: [0, 1, 0], g: -0.25},
    inflate: {k: 'inflate', s: 12, i: 12, p: [0, 0, 0], r: 0.02, st: 0.5, m: 1},
    pinch: {k: 'pinch', s: 13, i: 13, p: [0, 0, 0], r: 0.02, st: 0.5},
    flatten: {k: 'flatten', s: 14, i: 14, p: [0, 0.1, 0], r: 0.03, st: 0.5, x: [0, 1, 0], g: 0.1},
    shape: {k: 'shape', s: 15, i: 15, p: [0, 0, 0], r: 0.03, st: 0.5, x: [0, 1, 0], g: 0, sh: 'cube'},
    cutshape: {k: 'cutshape', s: 16, i: 16, p: [0, 0, 0], r: 0.02, st: 0.5, x: [0, 0, 1], g: 1.5, m: 1, sh: 'text',
        tx: 'HI 2!'},
    end: {k: 'end', s: 5, i: 6},
    undo: {k: 'undo', i: 7, t: 5},
    redo: {k: 'redo', i: 8, t: 5},
    lock: {k: 'lock', i: 9, p: [0, 0.05, 0], r: 0.045},
    unlock: {k: 'unlock', i: 10},
    save: {k: 'save', i: 11},
    hz: {k: 'hz', i: 12},
    msel: {k: 'msel', i: 20, md: 'v', sm: 'set', ids: [0, 4096, Number.MAX_SAFE_INTEGER]},
    mprim: {k: 'mprim', s: 21, i: 21, p: [0, 0.1, 0], r: 0.08, x: [0, 1, 0], g: 0.5, sh: 'cylinder', n: 16},
    mxf: {k: 'mxf', s: 22, i: 22, d: [0.01, 0, -0.02]},
    mext: {k: 'mext', s: 23, i: 23},
    minset: {k: 'minset', s: 24, i: 24, r: 0.01, m: 1},
    mbevel: {k: 'mbevel', s: 25, i: 25, r: 0.005, n: 2},
    mloop: {k: 'mloop', s: 26, i: 26, st: 0.5, e: [4096, Number.MAX_SAFE_INTEGER], n: 1},
    mmerge: {k: 'mmerge', s: 27, i: 27, r: 0.01, sm: 'dist'},
    mdel: {k: 'mdel', s: 28, i: 28},
    mfill: {k: 'mfill', s: 29, i: 29},
    mflip: {k: 'mflip', s: 30, i: 30},
    mmirror: {k: 'mmirror', s: 31, i: 31},
    mbake: {k: 'mbake', s: 32, i: 32},
    // Molecules (mod_vrmakerspace molecule builder): atoms and bonds in the mesh layer.
    qadd: {k: 'qadd', s: 33, i: 33, sh: 'Cl', ids: [4096], n: 1},
    qbond: {k: 'qbond', s: 34, i: 34, ids: [4096, 8192], n: 2},
    qdel: {k: 'qdel', s: 35, i: 35, ids: [4096], e: [4096, 8192]},
    qfill: {k: 'qfill', s: 36, i: 36},
});

test('the op kinds are the clay, mesh and molecule kinds of the contract', () => {
    assert.equal(OP_KINDS.length, 34);
    assert.deepEqual([...OP_KINDS].sort(), Object.keys(GOOD).sort());
    assert.equal(isOpKind('add'), true);
    assert.equal(isOpKind('erase'), false);
    assert.equal(isOpKind(1), false);
    assert.equal(MAX_OP_DATA, 1024);
});

test('every well-formed op passes unchanged', () => {
    for (const op of Object.values(GOOD)) {
        assert.equal(checkOp(JSON.stringify(op)), JSON.stringify(op), op.k);
    }
});

test('the other forms of the mesh ops pass unchanged', () => {
    const forms = [
        {k: 'msel', i: 1, sm: 'all'},
        {k: 'msel', i: 2, md: 'e', sm: 'add', ids: [4096, 8192]},
        {k: 'msel', i: 3, sm: 'linked', ids: []},
        {k: 'msel', i: 4, md: 'e', sm: 'loop', e: [0, 4096]},
        {k: 'mxf', s: 1, i: 5, p: [0, 0, 0], x: [0, 0, 1], g: -0.5},
        {k: 'mxf', s: 1, i: 6, p: [0, 0, 0], sc: [0.05, 1.5, 20]},
        {k: 'mmerge', s: 2, i: 7},
    ];
    for (const op of forms) {
        assert.equal(checkOp(JSON.stringify(op)), JSON.stringify(op), JSON.stringify(op));
    }
});

test('a mesh op is rebuilt in contract key order without the author', () => {
    const input = JSON.stringify({sc: [1, 2, 3], n: 4, e: [5, 6], ids: [7], sm: 'set', md: 'f', tx: 'A', a: 'u99', i: 8,
        k: 'msel'});
    assert.equal(checkOp(input), '{"k":"msel","i":8,"tx":"A","md":"f","sm":"set","ids":[7],"e":[5,6],"n":4,"sc":[1,2,3]}');
});

test('the largest selection the clients send fits; the size limit holds for id lists', () => {
    const big = Number.MAX_SAFE_INTEGER;
    const fits = JSON.stringify({k: 'msel', i: 2147483647, md: 'v', sm: 'add', ids: new Array(55).fill(big)});
    assert.equal(checkOp(fits), fits);
    assert.equal(checkOp(JSON.stringify({k: 'msel', i: 1, sm: 'add', ids: new Array(60).fill(big)})), null);
    // A frame with the same op, author included and quotes escaped, stays within the op frame limit.
    const frame = JSON.stringify({t: 'op', d: JSON.stringify({k: 'msel', a: peerId(1), i: 2147483647, md: 'v', sm: 'add',
        ids: new Array(53).fill(big)})});
    assert.ok(Buffer.byteLength(frame) <= Protocol.MAX_OP_FRAME);
    assert.equal(parse(frame).t, 'op');
});

test('the op is rebuilt in contract key order from known keys only, without the author', () => {
    const input = JSON.stringify({st: 0.5, r: 0.02, p: [0, 0, 0], a: 'u99', k: 'add', zz: {deep: true}, i: 3, s: 2});
    assert.equal(checkOp(input), '{"k":"add","s":2,"i":3,"p":[0,0,0],"r":0.02,"st":0.5}');
    // Numbers are re-serialised, the result is ASCII.
    assert.equal(checkOp('{ "k" : "save", "i" : 1E2 }'), '{"k":"save","i":100}');
    assert.equal(checkOp('{"k":"save","i":5,"note":"été"}'), '{"k":"save","i":5}');
});

test('malformed ops give null', () => {
    const bad = [
        undefined,
        null,
        42,
        '',
        '{',
        'not json',
        '[]',
        '"add"',
        'null',
        '{}',
        {k: 'erase'},
        {k: 5},
        {k: 'add', s: 0},
        {k: 'add', s: 1.5},
        {k: 'add', s: 2147483648},
        {k: 'add', i: -1},
        {k: 'undo', t: '5'},
        {k: 'add', p: [0, 0]},
        {k: 'add', p: [0, 0, 0, 0]},
        {k: 'add', p: [0, 'x', 0]},
        {k: 'add', p: [0, null, 0]},
        {k: 'add', p: {x: 0, y: 0, z: 0}},
        {k: 'grab', d: 'up'},
        {k: 'twist', x: [0, 1]},
        {k: 'add', r: '0.02'},
        {k: 'add', st: true},
        {k: 'twist', g: null},
        {k: 'add', a: 7},
        {k: 'add', a: 'x'.repeat(41)},
        {k: 'shape', sh: 5},
        {k: 'shape', sh: 'x'.repeat(41)},
        {k: 'shape', sh: 'text', tx: 'caf\u00e9'},
        {k: 'shape', sh: 'text', tx: 'a\nb'},
        {k: 'add', m: 0},
        {k: 'add', m: true},
        {k: 'msel', md: 1},
        {k: 'msel', md: 'a\nb'},
        {k: 'msel', sm: 5},
        {k: 'msel', sm: 'x'.repeat(41)},
        {k: 'msel', ids: 5},
        {k: 'msel', ids: '1,2'},
        {k: 'msel', ids: {0: 1}},
        {k: 'msel', ids: [-1]},
        {k: 'msel', ids: [1.5]},
        {k: 'msel', ids: ['1']},
        {k: 'msel', ids: [null]},
        {k: 'msel', ids: [[1]]},
        {k: 'msel', ids: [2 ** 53]},
        {k: 'mloop', e: [1]},
        {k: 'mloop', e: [1, 2, 3]},
        {k: 'mloop', e: [1, -2]},
        {k: 'mloop', e: [1, 2 ** 53]},
        {k: 'mloop', e: '1_2'},
        {k: 'mbevel', n: 0},
        {k: 'mbevel', n: 1.5},
        {k: 'mbevel', n: '2'},
        {k: 'mxf', sc: [1, 1]},
        {k: 'mxf', sc: [1, '1', 1]},
        {k: 'mxf', sc: 2},
    ];
    for (const value of bad) {
        const text = typeof value === 'string' || value === undefined || value === null || typeof value === 'number' ?
            value : JSON.stringify(value);
        assert.equal(checkOp(text), null, String(text));
    }
});

test('an op string longer than 1024 characters gives null', () => {
    const pad = 'x'.repeat(MAX_OP_DATA);
    assert.equal(checkOp(JSON.stringify({k: 'save', i: 1, pad})), null);
    const fit = JSON.stringify({k: 'save', i: 1, pad: 'x'.repeat(MAX_OP_DATA - 30)});
    assert.ok(fit.length <= MAX_OP_DATA);
    assert.equal(checkOp(fit), '{"k":"save","i":1}');
});

test('op and replay client frames parse into fresh objects', () => {
    const d = JSON.stringify(GOOD.add);
    assert.deepEqual(parse({t: 'op', d, extra: 1}), {t: 'op', d});
    assert.deepEqual(parse({t: 'replay', from: 0}), {t: 'replay', from: 0});
    assert.deepEqual(parse({t: 'replay', from: 123456, p: peerId(3)}), {t: 'replay', from: 123456});
    assert.deepEqual(parse({t: 'replay', from: Number.MAX_SAFE_INTEGER}), {t: 'replay', from: Number.MAX_SAFE_INTEGER});
});

test('malformed op and replay frames give null', () => {
    const bad = [
        {t: 'op'},
        {t: 'op', d: ''},
        {t: 'op', d: GOOD.add},
        {t: 'op', d: 5},
        {t: 'op', d: 'x'.repeat(1025)},
        {t: 'replay'},
        {t: 'replay', from: -1},
        {t: 'replay', from: 1.5},
        {t: 'replay', from: '3'},
        {t: 'replay', from: Number.MAX_SAFE_INTEGER + 1},
    ];
    for (const value of bad) {
        assert.equal(parse(value), null, JSON.stringify(value));
    }
});

test('an op frame may be at most 2048 bytes; other frames keep the 4096-byte limit', () => {
    assert.equal(Protocol.MAX_OP_FRAME, 2048);
    const d = JSON.stringify(GOOD.add);
    const frame = (padding) => JSON.stringify({t: 'op', d, pad: 'x'.repeat(padding)});
    const base = frame(0).length;
    assert.deepEqual(parse(frame(2048 - base)), {t: 'op', d});
    assert.equal(Buffer.byteLength(frame(2048 - base)), 2048);
    assert.equal(parse(frame(2049 - base)), null);
    // Multi-byte characters count as bytes.
    assert.equal(parse(JSON.stringify({t: 'op', d, pad: 'é'.repeat(1000)})), null);
    // A state frame of 3000 bytes is still fine.
    const state = JSON.stringify({t: 'state', d: STATE, pad: 'x'.repeat(3000 - STATE.length)});
    assert.deepEqual(parse(state), {t: 'state', d: STATE});
});

test('ops, replayed and gap builders', () => {
    const d = JSON.stringify(GOOD.save);
    const entry = Protocol.opEntry(7, peerId(2), d);
    assert.deepEqual(JSON.parse(entry), {n: 7, p: peerId(2), d});
    assert.deepEqual(JSON.parse(Protocol.ops([entry])), {t: 'ops', ops: [{n: 7, p: peerId(2), d}]});
    const second = Protocol.opEntry(8, peerId(3), d);
    assert.deepEqual(JSON.parse(Protocol.ops([entry, second], true)), {
        t: 'ops',
        r: 1,
        ops: [{n: 7, p: peerId(2), d}, {n: 8, p: peerId(3), d}],
    });
    assert.deepEqual(JSON.parse(Protocol.ops([], true)), {t: 'ops', r: 1, ops: []});
    assert.deepEqual(JSON.parse(Protocol.replayed(42)), {t: 'replayed', seq: 42});
    assert.deepEqual(JSON.parse(Protocol.gap(3, 10)), {t: 'gap', from: 3, first: 10});
    assert.equal(Protocol.MAX_REPLAY_FRAME, 512 * 1024);
});

test('welcome carries the room instance epoch and op sequence number when given', () => {
    const self = {sub: peerId(1), name: 'Sam', kind: 'attempt', state: null};
    const frame = JSON.parse(Protocol.welcome({
        self, max: 8, peers: [], exp: 1, posehz: 15, sculpt: {epoch: '0123456789abcdef', seq: 17, extra: 1},
    }));
    assert.deepEqual(frame.sculpt, {epoch: '0123456789abcdef', seq: 17});
    assert.equal(Object.hasOwn(JSON.parse(Protocol.welcome({self, max: 8, peers: [], exp: 1, posehz: 15})), 'sculpt'), false);
});

test('a molecule op may be as large as any other, and no larger', () => {
    const del = (count) => JSON.stringify({k: 'qdel', s: 1, i: 1, ids: Array.from({length: count}, (none, j) => 4096 + j)});
    const fits = del(180);
    assert.ok(fits.length > 900 && fits.length <= MAX_OP_DATA);
    assert.equal(checkOp(fits), fits);
    assert.ok(del(250).length > MAX_OP_DATA);
    assert.equal(checkOp(del(250)), null);
    assert.equal(checkOp(JSON.stringify({...GOOD.qadd, sh: 'C'.repeat(41)})), null);
    assert.equal(checkOp(JSON.stringify({...GOOD.qdel, e: [4096, 8192, 12288]})), null);
    assert.equal(checkOp(JSON.stringify({...GOOD.qfill, ids: [-1]})), null);
});

// The drift check of the kinds: this relay drops a kind it does not know. The original is VRMAKERSPACE_OPS_ORIGINAL (a
// path), else a moodle-mod_vrmakerspace checkout next to this repo; with neither the check is skipped, or fails when
// VRMAKERSPACE_OPS_REQUIRED=1 (before a push: README, "The makerspace's kinds of change").
test('the op kinds are those mod_vrmakerspace sends, and its molecule ops pass unchanged', async(t) => {
    const original = process.env.VRMAKERSPACE_OPS_ORIGINAL
        || fileURLToPath(new URL('../../../moodle-mod_vrmakerspace/js/engine/ops.js', import.meta.url));
    if (!existsSync(original)) {
        const why = `no mod_vrmakerspace ops at ${original}: set VRMAKERSPACE_OPS_ORIGINAL to its js/engine/ops.js, or check `
            + 'moodle-mod_vrmakerspace out next to vrroom-companion';
        assert.notEqual(process.env.VRMAKERSPACE_OPS_REQUIRED, '1', why);
        t.skip(why);
        return;
    }
    const {KINDS, cleanOp} = await import(pathToFileURL(original).href);
    assert.deepEqual([...OP_KINDS].sort(), [...KINDS].sort());
    const ops = [
        {k: 'qadd', s: 1, i: 1, p: [0.1, -0.2, 0.05], sh: 'C'},
        {k: 'qadd', s: 1, i: 2, sh: 'Cl', ids: [4096], n: 1},
        {k: 'qbond', s: 1, i: 3, ids: [4096, 8192], n: 2},
        {k: 'qdel', s: 1, i: 4, ids: Array.from({length: 120}, (none, j) => 4096 + j), e: [4096, 8192]},
        {k: 'qfill', s: 1, i: 5},
    ];
    for (const op of ops) {
        const sent = cleanOp({...op, a: 'p1'});
        assert.ok(sent, op.k);
        const {a, ...rest} = sent;
        assert.equal(a, 'p1');
        assert.deepEqual(JSON.parse(checkOp(JSON.stringify(sent))), rest);
    }
});
