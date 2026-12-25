// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync tests: the voice channel follows the room — nobody listens unseen or stays after leaving, and a muted
// person who connects to the voice server anew is stopped.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Rooms} from '../src/rooms.js';
import {delay, fakeSession, makeClaims, peerId, roomId} from './helpers.js';

const T0 = 1760000000000;

/**
 * Rooms with a LiveKit whose voice channel holds the given people.
 *
 * @param {Object} [options] Rooms options.
 * @returns {{rooms: Rooms, voice: Map<string, boolean>, calls: Array, admit: Function, sweep: Function}} voice: identity
 *     to whether they may publish.
 */
const makeVoice = (options = {}) => {
    const voice = new Map();
    const calls = [];
    const livekit = {
        enabled: true,
        listParticipants: async () => [...voice].map(([identity, canPublish]) => ({identity, canPublish})),
        removeParticipant: async (room, identity) => {
            calls.push(['remove', room, identity]);
            voice.delete(identity);
        },
        setCanPublish: async (room, identity, can) => {
            calls.push(['publish', room, identity, can]);
            if (voice.has(identity)) {
                voice.set(identity, can);
            }
        },
    };
    const rooms = new Rooms(Object.assign({maxRoomPeers: 50, maxRooms: 10, graceMs: 10000, poseHz: 15, livekit}, options));
    return {
        rooms, voice, calls, livekit,
        admit: (n, claims = {}) => {
            const session = fakeSession();
            assert.deepEqual(rooms.admit(session, makeClaims(Object.assign({sub: peerId(n)}, claims)), T0), {ok: true});
            return session;
        },
        sweep: async (time) => {
            rooms.sweep(time);
            await delay(5);
        },
    };
};

test('someone in the voice channel who is not in the room is removed; the people in the room stay', async () => {
    const {voice, calls, admit, sweep} = makeVoice();
    admit(1);
    admit(2);
    voice.set(peerId(1), true).set(peerId(2), true).set(peerId(9), true);
    await sweep(T0 + 2000);
    assert.deepEqual(calls, [['remove', roomId(1), peerId(9)]]);
    // Again with the same voice token.
    voice.set(peerId(9), true);
    await sweep(T0 + 4000);
    assert.equal(calls.length, 2);
    assert.deepEqual([...voice.keys()], [peerId(1), peerId(2)]);
});

test('someone who left or whose session ended does not get back into the voice channel; a short drop-out changes nothing', async () => {
    const {rooms, voice, calls, admit, sweep} = makeVoice();
    admit(1);
    const b = admit(2);
    voice.set(peerId(1), true).set(peerId(2), true);
    rooms.away(b.room, b.peer, T0);
    await sweep(T0 + 2000);
    assert.deepEqual(calls, []);
    rooms.remove(b.room, b.peer, 'left');
    voice.set(peerId(2), true);
    calls.length = 0;
    await sweep(T0 + 4000);
    assert.deepEqual(calls, [['remove', roomId(1), peerId(2)]]);
});

test('a muted person who connects to voice anew is stopped at the next sweep, a second later', async () => {
    const {rooms, voice, calls, admit, sweep} = makeVoice();
    const t = admit(1, {moderate: true});
    admit(2);
    voice.set(peerId(1), true).set(peerId(2), true);
    rooms.moderate(t.room, t.peer, {t: 'x', do: 'mute', to: peerId(2)}, '{}');
    await sweep(T0 + 1000);
    calls.length = 0;
    await sweep(T0 + 2000);
    assert.deepEqual(calls, [], 'already stopped');
    // A fresh token says they may publish.
    voice.set(peerId(2), true);
    await sweep(T0 + 3000);
    assert.deepEqual(calls, [['publish', roomId(1), peerId(2), false]]);
    assert.equal(voice.get(peerId(1)), true);
});

test('nobody is removed right after a start, without an answer, or who joined while LiveKit was answering', async () => {
    const started = makeVoice({voiceFrom: T0 + 30000});
    started.admit(1);
    started.voice.set(peerId(9), true);
    await started.sweep(T0 + 29000);
    assert.deepEqual(started.calls, []);
    await started.sweep(T0 + 30000);
    assert.equal(started.calls.length, 1);

    const silent = makeVoice();
    silent.livekit.listParticipants = async () => null;
    silent.admit(1);
    await silent.sweep(T0 + 2000);
    assert.deepEqual(silent.calls, []);

    const late = makeVoice();
    late.admit(1);
    late.voice.set(peerId(1), true).set(peerId(2), true);
    late.rooms.sweep(T0 + 2000);
    late.admit(2);
    await delay(5);
    assert.deepEqual(late.calls, []);
});
