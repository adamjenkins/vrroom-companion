// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: client frame parsing, server frame builders, the codec copy.

import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import * as Protocol from '../src/protocol.js';
import {POSE, STATE, peerId} from './helpers.js';

const {parseClient, UNKNOWN} = Protocol;

/**
 * Parse a JSON value as a text frame.
 *
 * @param {*} value
 * @returns {*}
 */
const parse = (value) => parseClient(Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)), false);

test('every client frame type parses into a fresh object with known keys only', () => {
    assert.deepEqual(parse({t: 'hello', token: 'a.b.c', extra: 1}), {t: 'hello', token: 'a.b.c'});
    assert.deepEqual(parse({t: 'auth', token: 'a.b.c'}), {t: 'auth', token: 'a.b.c'});
    assert.deepEqual(parse({t: 'pose', d: POSE, x: true}), {t: 'pose', d: POSE});
    assert.deepEqual(parse({t: 'state', d: STATE}), {t: 'state', d: STATE});
    assert.deepEqual(parse({t: 'state', d: STATE, to: peerId(7)}), {t: 'state', d: STATE, to: peerId(7)});
    assert.deepEqual(parse({t: 'state', d: STATE, to: null}), {t: 'state', d: STATE});
    assert.deepEqual(parse({t: 'ping', n: 0}), {t: 'ping', n: 0});
    assert.deepEqual(parse({t: 'ping', n: 2147483647}), {t: 'ping', n: 2147483647});
    assert.deepEqual(parse({t: 'leave'}), {t: 'leave'});
});

test('an unknown type is reported as unknown, not malformed', () => {
    assert.equal(parse({t: 'future'}), UNKNOWN);
    assert.equal(parse({t: 'chat', text: 'hi'}), UNKNOWN);
});

test('malformed frames give null', () => {
    const bad = [
        'not json',
        '[]',
        '"string"',
        'null',
        '42',
        {},
        {t: 1},
        {t: 'hello'},
        {t: 'hello', token: ''},
        {t: 'hello', token: 'x'.repeat(3001)},
        {t: 'auth', token: 5},
        {t: 'pose'},
        {t: 'pose', d: {t: 'p'}},
        {t: 'pose', d: 'x'.repeat(2049)},
        {t: 'state', d: 'x'.repeat(2049)},
        {t: 'state', d: STATE, to: 'ABC'},
        {t: 'state', d: STATE, to: 12},
        {t: 'ping'},
        {t: 'ping', n: -1},
        {t: 'ping', n: 2147483648},
        {t: 'ping', n: 1.5},
    ];
    for (const value of bad) {
        assert.equal(parse(value), null, JSON.stringify(value));
    }
});

test('binary frames and frames over 4096 bytes give null', () => {
    assert.equal(parseClient(Buffer.from(JSON.stringify({t: 'leave'})), true), null);
    const big = JSON.stringify({t: 'future', pad: 'x'.repeat(4100)});
    assert.equal(parseClient(Buffer.from(big), false), null);
});

test('server frame builders', () => {
    const self = {sub: peerId(1), name: 'Sam', kind: 'attempt', state: null};
    const other = {sub: peerId(2), name: 'Kim', kind: 'preview', state: STATE};
    assert.deepEqual(JSON.parse(Protocol.welcome({self, max: 50, peers: [other], exp: 123, posehz: 15})), {
        t: 'welcome',
        protocol: 1,
        server: '0.2.3',
        self: {p: peerId(1), name: 'Sam', kind: 'attempt'},
        room: {max: 50},
        peers: [{p: peerId(2), name: 'Kim', kind: 'preview', s: STATE}],
        exp: 123,
        posehz: 15,
        features: ['hands1', 'seats1', 'slides1', 'actors1', 'exhibit1', 'floor1', 'dance1', 'goal1',
            'world1', 'fly1', 'poke1', 'follow1', 'message1', 'moderate1', 'onetoone1', 'group1'],
    });
    assert.deepEqual(JSON.parse(Protocol.join(other)), {t: 'join', peer: {p: peerId(2), name: 'Kim', kind: 'preview'}});
    assert.deepEqual(JSON.parse(Protocol.leave(peerId(2), 'timeout')), {t: 'leave', p: peerId(2), r: 'timeout'});
    assert.deepEqual(JSON.parse(Protocol.poses([[peerId(2), POSE]])), {t: 'poses', b: [[peerId(2), POSE]]});
    assert.deepEqual(JSON.parse(Protocol.state(peerId(2), STATE)), {t: 'state', p: peerId(2), d: STATE});
    assert.deepEqual(JSON.parse(Protocol.authok(99)), {t: 'authok', exp: 99});
    assert.deepEqual(JSON.parse(Protocol.pong(5)), {t: 'pong', n: 5});
    assert.deepEqual(JSON.parse(Protocol.error('full')), {t: 'error', code: 'full'});
});

test('constants match the contract', () => {
    assert.equal(Protocol.SUBPROTOCOL, 'vrroom-sync.1');
    assert.equal(Protocol.MAX_FRAME, 4096);
    assert.deepEqual({...Protocol.CLOSE}, {
        NORMAL: 1000, GOING_AWAY: 1001, TOO_BIG: 1009, PROTOCOL: 4000, HELLO_TIMEOUT: 4001, SLOW: 4008,
        UNAUTHORISED: 4401, FORBIDDEN: 4403, REPLACED: 4409, EXPIRED: 4410, REMOVED: 4412, RATE: 4429, FULL: 4503, BUSY: 4504,
    });
});

/**
 * The fields a codec reads from a message (message.<name>), sorted.
 *
 * @param {string} text A codec's source.
 * @returns {string[]}
 */
const fieldsRead = (text) => [...new Set([...text.matchAll(/\bmessage\.([A-Za-z_]\w*)/g)].map((m) => m[1]))].sort();

// The codec drift check: the copy must be mod_vrroom's live/codec.js, line for line, so this relay passes on every field
// the browsers send, under the same rule (a field added there, rl, hc, is otherwise dropped here). The original is
// VRROOM_CODEC_ORIGINAL (a path), else a moodle-mod_vrroom checkout next to this repo; with neither the check is
// skipped, or fails when VRROOM_CODEC_REQUIRED=1 (before a push: README, "Before each push").
test('the codec copy is identical to mod_vrroom\'s live/codec.js (VRROOM_CODEC_ORIGINAL, or a checkout next to this one)',
    (t) => {
        const original = process.env.VRROOM_CODEC_ORIGINAL
            || fileURLToPath(new URL('../../../moodle-mod_vrroom/runtime/builtin/amd/src/live/codec.js', import.meta.url));
        if (!existsSync(original)) {
            const why = `no mod_vrroom codec at ${original}: set VRROOM_CODEC_ORIGINAL to its `
                + 'runtime/builtin/amd/src/live/codec.js, or check moodle-mod_vrroom out next to vrroom-companion';
            assert.notEqual(process.env.VRROOM_CODEC_REQUIRED, '1', why);
            t.skip(why);
            return;
        }
        const copy = readFileSync(new URL('../src/codec.js', import.meta.url), 'utf8');
        const lines = copy.split('\n');
        assert.match(lines[0], /^\/\/ Copied verbatim from moodle-mod_vrroom /);
        assert.match(lines[1], /^\/\/ Keep both copies identical/);
        assert.equal(lines[2], '// SPDX-License-Identifier: GPL-3.0-or-later');
        const want = readFileSync(original, 'utf8');
        const have = lines.slice(3).join('\n');
        if (have === want) {
            return;
        }
        const missing = fieldsRead(want).filter((f) => !fieldsRead(have).includes(f));
        const a = have.split('\n');
        const b = want.split('\n');
        let i = 0;
        while (i < Math.min(a.length, b.length) && a[i] === b[i]) {
            i++;
        }
        assert.fail(`src/codec.js has drifted from ${original}: `
            + (missing.length ? `fields it does not read: ${missing.join(', ')}; ` : '')
            + `first difference at its line ${i + 4}:\n  copy: ${a[i] === undefined ? '(end)' : a[i]}`
            + `\n  main: ${b[i] === undefined ? '(end)' : b[i]}\nCopy it again (README, "Before each push").`);
    });
