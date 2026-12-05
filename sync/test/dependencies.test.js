// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the installed WebSocket library is not a release with a known advisory.

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';

/**
 * A version string as numbers [major, minor, patch].
 *
 * @param {string} version
 * @returns {number[]}
 */
const parts = (version) => version.split('.').map((part) => Number.parseInt(part, 10));

/**
 * Whether version a is at least version b.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
const atLeast = (a, b) => {
    const [x, y] = [parts(a), parts(b)];
    for (let i = 0; i < 3; i++) {
        if (x[i] !== y[i]) {
            return x[i] > y[i];
        }
    }
    return true;
};

test('ws is 8.23.1 or later (GHSA-37g9-w4hg-h9qr: unbounded automatic pongs exhaust memory up to 8.22.2)', () => {
    const require = createRequire(import.meta.url);
    const installed = JSON.parse(readFileSync(require.resolve('ws/package.json'), 'utf8')).version;
    assert.ok(atLeast(installed, '8.23.1'), `installed ws ${installed}`);
    const declared = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies.ws;
    assert.ok(atLeast(declared, '8.23.1'), `package.json ws ${declared}`);
});
