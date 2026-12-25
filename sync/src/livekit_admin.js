// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2024 LiveKit, Inc.
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: optional removal of a participant from the LiveKit room when they leave the sync room, a teacher's
// mute (UpdateParticipant, canPublish), the list of people in a voice room (ListParticipants), and a reachability probe of the LiveKit API for the status (ListRooms,
// the cheapest authenticated call).
//
// The Twirp requests (POST /twirp/livekit.RoomService/RemoveParticipant, JSON body {room, identity}; POST
// /twirp/livekit.RoomService/UpdateParticipant, body {room, identity, permission}; POST
// /twirp/livekit.RoomService/ListParticipants, body {room}; POST
// /twirp/livekit.RoomService/ListRooms, body {}) and the grants {roomAdmin: true, room} and {roomList: true}
// mirror livekit-server-sdk 2.19.1
// (src/RoomServiceClient.ts, src/TwirpRPC.ts, src/ServiceBase.ts; Apache-2.0). No LiveKit code is
// copied: the request is built with fetch and our own HS256 signer.

import {sign} from './jwt.js';

/** Twirp path of RoomService.RemoveParticipant. */
export const REMOVE_PATH = '/twirp/livekit.RoomService/RemoveParticipant';

/** Twirp path of RoomService.ListRooms (the probe). */
export const LIST_PATH = '/twirp/livekit.RoomService/ListRooms';

/** Twirp path of UpdateParticipant (a teacher's mute, moderate1). */
export const UPDATE_PATH = '/twirp/livekit.RoomService/UpdateParticipant';

/** Twirp path of ListParticipants (who is in a voice room). */
export const PARTICIPANTS_PATH = '/twirp/livekit.RoomService/ListParticipants';

/** Lifetime of the admin token, in seconds. */
export const ADMIN_TOKEN_TTL = 60;

/** Request timeout, in ms. */
export const TIMEOUT_MS = 3000;

/**
 * Create the LiveKit admin client.
 *
 * @param {{url?: string, key?: string, secret?: string}} settings LiveKit API URL (http(s), no
 *     trailing slash), API key and API secret. Disabled unless all three are set.
 * @param {{fetch?: Function, now?: function(): number, log?: Object}} options now in ms.
 * @returns {{enabled: boolean, removeParticipant: function(string, string): Promise<void>,
 *     setCanPublish: function(string, string, boolean): Promise<void>, listParticipants: function(string): Promise<?Array>,
 *     probe: function(): Promise<string>}}
 */
export const createLiveKitAdmin = (settings = {}, options = {}) => {
    const url = typeof settings.url === 'string' ? settings.url.replace(/\/+$/, '') : '';
    const key = typeof settings.key === 'string' ? settings.key : '';
    const secret = typeof settings.secret === 'string' ? settings.secret : '';
    const enabled = url !== '' && key !== '' && secret !== '';
    const doFetch = options.fetch || globalThis.fetch;
    const now = options.now || Date.now;
    const log = options.log || null;

    /**
     * Remove a participant from a LiveKit room. Never rejects; failures are logged with the HTTP
     * status only.
     *
     * @param {string} room LiveKit room name (the sync room id).
     * @param {string} identity Participant identity (the peer id).
     * @returns {Promise<void>}
     */
    const removeParticipant = async (room, identity) => {
        if (!enabled) {
            return;
        }
        const nbf = Math.floor(now() / 1000);
        const token = sign({iss: key, nbf, exp: nbf + ADMIN_TOKEN_TTL, video: {roomAdmin: true, room}}, secret);
        try {
            const response = await doFetch(url + REMOVE_PATH, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json;charset=UTF-8',
                    'Authorization': 'Bearer ' + token,
                },
                body: JSON.stringify({room, identity}),
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            try {
                await response.arrayBuffer();
            } catch (e) {
                // The body is not needed.
            }
            if (!response.ok && log) {
                // 404: the person was not (or no longer) in the voice room, which is normal.
                const level = response.status === 404 ? 'debug' : 'warn';
                log[level]('livekit_remove_failed', {status: response.status});
            }
        } catch (e) {
            if (log) {
                log.warn('livekit_remove_failed', {status: 0});
            }
        }
    };

    /**
     * Allow or stop a participant's microphone (a teacher's mute and unmute, moderate1): UpdateParticipant with the
     * permission Moodle's room token grants (subscribe, publish the microphone only, no data), canPublish as given.
     * LiveKit unpublishes the participant's tracks when publishing is revoked. Never rejects; failures are logged
     * without names or ids.
     *
     * @param {string} room LiveKit room name (the sync room id).
     * @param {string} identity Participant identity (the peer id).
     * @param {boolean} canPublish
     * @returns {Promise<void>}
     */
    const setCanPublish = async (room, identity, canPublish) => {
        if (!enabled) {
            return;
        }
        const nbf = Math.floor(now() / 1000);
        const token = sign({iss: key, nbf, exp: nbf + ADMIN_TOKEN_TTL, video: {roomAdmin: true, room}}, secret);
        try {
            const response = await doFetch(url + UPDATE_PATH, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json;charset=UTF-8',
                    'Authorization': 'Bearer ' + token,
                },
                body: JSON.stringify({room, identity, permission: {canSubscribe: true, canPublish: canPublish === true,
                    canPublishData: false, canPublishSources: ['MICROPHONE']}}),
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            try {
                await response.arrayBuffer();
            } catch (e) {
                // The body is not needed.
            }
            if (!response.ok && log) {
                // 404: not (or no longer) in the voice room, which is normal.
                log[response.status === 404 ? 'debug' : 'warn']('livekit_update_failed', {status: response.status});
            }
        } catch (e) {
            if (log) {
                log.warn('livekit_update_failed', {status: 0});
            }
        }
    };

    /**
     * The people in a LiveKit room. Never rejects. A failure is logged at debug level only: this is asked every few
     * seconds, and the probe reports a LiveKit that does not answer.
     *
     * @param {string} room LiveKit room name (the sync room id).
     * @returns {Promise<?Array<{identity: string, canPublish: boolean}>>} Null when LiveKit gave no usable answer.
     */
    const listParticipants = async (room) => {
        if (!enabled) {
            return null;
        }
        const nbf = Math.floor(now() / 1000);
        const token = sign({iss: key, nbf, exp: nbf + ADMIN_TOKEN_TTL, video: {roomAdmin: true, room}}, secret);
        try {
            const response = await doFetch(url + PARTICIPANTS_PATH, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json;charset=UTF-8',
                    'Authorization': 'Bearer ' + token,
                },
                body: JSON.stringify({room}),
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            const text = await response.text();
            if (response.ok) {
                const answer = JSON.parse(text);
                const people = answer && Array.isArray(answer.participants) ? answer.participants : [];
                return people.filter((person) => person && typeof person.identity === 'string' && person.identity !== '')
                    .map((person) => {
                        // Twirp's JSON has the proto names (can_publish); camelCase is an option of the server.
                        const may = person.permission || {};
                        return {identity: person.identity, canPublish: (may.can_publish ?? may.canPublish) !== false};
                    });
            }
            if (log) {
                log.debug('livekit_list_failed', {status: response.status});
            }
        } catch (e) {
            if (log) {
                log.debug('livekit_list_failed', {status: 0});
            }
        }
        return null;
    };

    /**
     * Ask LiveKit for its room list, only to see whether it answers and accepts the key. Never rejects.
     *
     * @returns {Promise<string>} 'off' when disabled, 'ok', 'unauthorised' (401/403) or 'unreachable'
     *     (no answer, a timeout or any other status).
     */
    const probe = async () => {
        if (!enabled) {
            return 'off';
        }
        const nbf = Math.floor(now() / 1000);
        const token = sign({iss: key, nbf, exp: nbf + ADMIN_TOKEN_TTL, video: {roomList: true}}, secret);
        try {
            const response = await doFetch(url + LIST_PATH, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json;charset=UTF-8',
                    'Authorization': 'Bearer ' + token,
                },
                body: '{}',
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            try {
                await response.arrayBuffer();
            } catch (e) {
                // The body is not needed.
            }
            if (response.ok) {
                return 'ok';
            }
            return response.status === 401 || response.status === 403 ? 'unauthorised' : 'unreachable';
        } catch (e) {
            return 'unreachable';
        }
    };

    return Object.freeze({enabled, removeParticipant, setCanPublish, listParticipants, probe});
};
