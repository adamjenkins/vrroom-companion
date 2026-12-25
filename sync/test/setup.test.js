// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: scripts/setup.sh, run with options in a throw-away copy of the repository (fake podman and
// systemctl that only record their calls; nothing is built or started).

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync}
    from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, before, describe, test} from 'node:test';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/**
 * A copy of the files setup.sh uses, a home directory, and fake podman and systemctl.
 *
 * @returns {{root: string, home: string, calls: string, base: string}}
 */
const makeCopy = () => {
    const base = mkdtempSync(join(tmpdir(), 'vrroom-setup-'));
    const root = join(base, 'repo');
    for (const path of ['scripts', 'quadlet', 'livekit/livekit.yaml.template', '.env.example', 'sync/package.json']) {
        cpSync(join(REPO, path), join(root, path), {recursive: true});
    }
    const home = join(base, 'home');
    const bin = join(base, 'bin');
    mkdirSync(home);
    mkdirSync(bin);
    const calls = join(base, 'calls');
    for (const name of ['podman', 'systemctl']) {
        writeFileSync(join(bin, name), `#!/bin/sh\ncat >/dev/null 2>&1\necho "${name} $*" >> "${calls}"\n`);
        chmodSync(join(bin, name), 0o755);
    }
    return {root, home, calls, base, bin};
};

/**
 * Run setup.sh with options, without a terminal.
 *
 * @param {Object} copy
 * @param {string[]} args
 * @returns {{status: number, out: string}}
 */
const setup = (copy, args) => {
    const result = spawnSync('bash', [join(copy.root, 'scripts', 'setup.sh'), ...args], {
        env: {PATH: `${copy.bin}:${process.env.PATH}`, HOME: copy.home},
        input: '',
        encoding: 'utf8',
    });
    return {status: result.status, out: result.stdout + result.stderr};
};

/**
 * The active KEY=value lines of a file.
 *
 * @param {string} file
 * @returns {Object<string, string>}
 */
const envOf = (file) => Object.fromEntries(readFileSync(file, 'utf8').split('\n')
    .filter((line) => /^[A-Z_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

test('every file names the same LiveKit version, 1.14.0 or later (livekit/livekit#5335)', () => {
    const found = [];
    for (const file of ['compose.yaml', '.env.example', 'quadlet/vrroom-livekit.container', 'README.md']) {
        const text = readFileSync(join(REPO, file), 'utf8');
        const tags = [...text.matchAll(/(?:livekit-server:(?:\$\{LIVEKIT_TAG:-)?|LIVEKIT_TAG=|`LIVEKIT_TAG` \| `)(v[0-9.]+)/g)]
            .map((match) => match[1]);
        assert.ok(tags.length > 0, `${file} names a version`);
        found.push(...tags);
    }
    assert.equal(new Set(found).size, 1, found.join(' '));
    const [major, minor] = found[0].slice(1).split('.').map(Number);
    assert.ok(major > 1 || (major === 1 && minor >= 14), found[0]);
});

describe('scripts/setup.sh with podman compose', () => {
    let copy;
    before(() => {
        copy = makeCopy();
    });
    after(() => rmSync(copy.base, {recursive: true, force: true}));

    test('a first run writes .env and the LiveKit configuration, shows no secret and starts nothing', () => {
        const {status, out} = setup(copy, ['--compose', '--yes', '--moodle',
            'https://moodle.example.edu/lms/, https://moodle.example.edu/other', '--ip', '203.0.113.5']);
        assert.equal(status, 0, out);
        const env = envOf(join(copy.root, '.env'));
        assert.equal(env.VRROOM_SYNC_ISSUERS, 'https://moodle.example.edu/lms,https://moodle.example.edu/other');
        assert.equal(env.VRROOM_SYNC_ORIGINS, 'https://moodle.example.edu');
        assert.match(out, /Only sites with the same administrators may share a stack/);
        assert.equal(env.LIVEKIT_NODE_IP, '203.0.113.5');
        assert.equal(env.LIVEKIT_API_URL, 'http://127.0.0.1:7880');
        assert.match(env.VRROOM_SYNC_SECRET, /^[0-9a-f]{64}$/);
        assert.equal(statSync(join(copy.root, '.env')).mode & 0o777, 0o600);
        const yaml = join(copy.root, 'livekit', 'livekit.yaml');
        assert.equal(statSync(yaml).mode & 0o777, 0o600);
        assert.match(readFileSync(yaml, 'utf8'), /203\.0\.113\.5/);
        assert.equal(out.includes(env.VRROOM_SYNC_SECRET), false);
        assert.equal(out.includes(env.LIVEKIT_API_SECRET), false);
        assert.match(out, /podman compose up -d --build/);
        assert.equal(existsSync(copy.calls), false, 'nothing was built or started');
        assert.equal(readdirSync(copy.root).some((name) => name.startsWith('.env.backup-')), false);
    });

    test('a second run backs up .env first, keeps the secrets and the lines edited by hand', () => {
        const file = join(copy.root, '.env');
        const before = envOf(file);
        writeFileSync(file, readFileSync(file, 'utf8') + 'VRROOM_SYNC_MAX_ROOMS=7\n');
        const {status, out} = setup(copy, ['--compose', '--yes', '--no-voice', '--moodle', 'https://other.example.org']);
        assert.equal(status, 0, out);
        const env = envOf(file);
        assert.equal(env.VRROOM_SYNC_SECRET, before.VRROOM_SYNC_SECRET);
        assert.equal(env.VRROOM_SYNC_MAX_ROOMS, '7');
        assert.equal(env.VRROOM_SYNC_ISSUERS, 'https://other.example.org');
        assert.equal(env.LIVEKIT_API_URL, '');
        assert.doesNotMatch(out, /share a stack/, 'one site needs no warning');
        const backups = readdirSync(copy.root).filter((name) => name.startsWith('.env.backup-'));
        assert.equal(backups.length, 1);
        const backup = join(copy.root, backups[0]);
        assert.equal(statSync(backup).mode & 0o777, 0o600);
        assert.equal(envOf(backup).VRROOM_SYNC_ISSUERS, before.VRROOM_SYNC_ISSUERS);
        assert.equal(envOf(backup).VRROOM_SYNC_MAX_ROOMS, '7');
        assert.match(out, /up -d --build vrroom-sync/);
    });

    test('--show prints the shared secret', () => {
        const {status, out} = setup(copy, ['--compose', '--yes', '--no-voice', '--show', '--moodle', 'https://other.example.org']);
        assert.equal(status, 0, out);
        assert.ok(out.includes(envOf(join(copy.root, '.env')).VRROOM_SYNC_SECRET));
    });

    test('a wrong address, or a missing one without a terminal, is refused', () => {
        assert.notEqual(setup(copy, ['--compose', '--yes', '--moodle', 'ftp://moodle.example.org']).status, 0);
        const fresh = makeCopy();
        try {
            const {status, out} = setup(fresh, ['--compose', '--yes', '--ip', '203.0.113.5']);
            assert.notEqual(status, 0);
            assert.match(out, /--moodle/);
        } finally {
            rmSync(fresh.base, {recursive: true, force: true});
        }
    });
});

describe('scripts/setup.sh with the Quadlet units', () => {
    let copy;
    before(() => {
        copy = makeCopy();
    });
    after(() => rmSync(copy.base, {recursive: true, force: true}));

    test('it loads the Podman secrets and installs the units, and starts nothing without --start', () => {
        const {status, out} = setup(copy, ['--yes', '--moodle', 'https://moodle.example.edu', '--ip', '203.0.113.5']);
        assert.equal(status, 0, out);
        const units = join(copy.home, '.config', 'containers', 'systemd');
        assert.ok(existsSync(join(units, 'vrroom-sync.container')));
        assert.ok(existsSync(join(units, 'vrroom-livekit.container')));
        assert.ok(existsSync(join(copy.home, '.config', 'vrroom-companion', 'livekit.yaml')));
        const calls = readFileSync(copy.calls, 'utf8').trim().split('\n');
        assert.deepEqual(calls.map((line) => line.split(' ').slice(0, 3).join(' ')).sort(), [
            'podman secret create', 'podman secret create', 'podman secret create',
        ]);
        assert.match(out, /systemctl --user start vrroom-sync vrroom-livekit/);
    });

    test('--start builds the image of this version and starts both services', () => {
        rmSync(copy.calls, {force: true});
        const {status, out} = setup(copy, ['--yes', '--start', '--moodle', 'https://moodle.example.edu', '--ip', '203.0.113.5']);
        assert.equal(status, 0, out);
        const version = JSON.parse(readFileSync(join(REPO, 'sync', 'package.json'), 'utf8')).version;
        const calls = readFileSync(copy.calls, 'utf8');
        assert.ok(calls.includes(`podman build -t localhost/vrroom-sync:${version} `), calls);
        assert.match(calls, /podman pull docker\.io\/livekit\/livekit-server:v/);
        assert.match(calls, /systemctl --user daemon-reload/);
        assert.match(calls, /systemctl --user restart vrroom-sync vrroom-livekit/);
    });
});
