// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: HS256 JSON Web Tokens (sign and verify) with node:crypto only.

import {createHmac, timingSafeEqual} from 'node:crypto';
import {stripSlashes} from './config.js';

/** Expected audience. */
export const AUDIENCE = 'vrroom-sync';

/** Token format version. */
export const TOKEN_VERSION = 1;

/** Largest token accepted, in characters. */
export const MAX_TOKEN_LENGTH = 3000;

/** Clock leeway for nbf and iat, in seconds. */
export const LEEWAY = 30;

/** Largest lifetime (exp - iat) per purpose, in seconds. */
export const MAX_LIFETIME = Object.freeze({join: 300, test: 60});

/** Audience of a presence receipt (present1): Moodle, never this server. */
export const RECEIPT_AUDIENCE = 'vrroom-moodle';

/** Purpose claim of a presence receipt. */
export const RECEIPT_PURPOSE = 'present';

/** Lifetime of a presence receipt (exp - iat), in seconds; Moodle refuses a longer one. */
export const RECEIPT_LIFETIME = 120;

/** Close codes used as results (the same numbers as the wire protocol). */
const UNAUTHORISED = 4401;
const FORBIDDEN = 4403;

/** One base64url part. */
const PART = /^[A-Za-z0-9_-]+$/;

/** Peer id, room id and challenge nonce shapes. */
const PEER_ID = /^[0-9a-f]{32}$/;
const ROOM_ID = /^r[0-9a-f]{32}$/;
const NONCE = /^[0-9a-f]{32}$/;

/**
 * Base64url of a JSON value.
 *
 * @param {*} value
 * @returns {string}
 */
const encodePart = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

/**
 * Parse a base64url JSON part into a plain object, or null.
 *
 * @param {string} part
 * @returns {Object|null}
 */
const decodePart = (part) => {
    try {
        const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch (e) {
        return null;
    }
};

/**
 * HMAC-SHA256 of the signing input.
 *
 * @param {string} input header.payload
 * @param {string} secret
 * @returns {Buffer}
 */
const mac = (input, secret) => createHmac('sha256', secret).update(input, 'utf8').digest();

/**
 * Sign a payload (header {"typ":"JWT","alg":"HS256"}, as Firebase php-jwt writes it).
 *
 * @param {Object} payload
 * @param {string} secret
 * @returns {string}
 */
export const sign = (payload, secret) => {
    const input = encodePart({typ: 'JWT', alg: 'HS256'}) + '.' + encodePart(payload);
    return input + '.' + mac(input, secret).toString('base64url');
};

/**
 * A presence receipt (present1): this server's signed statement that a peer is in a room now. Signed with the shared
 * secret, as Moodle signs join tokens, but for the audience 'vrroom-moodle' and the purpose 'present', so that it can
 * never be taken for a join token here (audience 'vrroom-sync') and a join token never for a receipt there.
 *
 * @param {{iss: (string|undefined), sub: string, room: string, now: number}} what iss the Moodle site that issued the
 *     peer's verified join token (left out when empty); sub the peer id and room the room id, both from the verified
 *     join token of the room the server holds the peer in; now in unix seconds.
 * @param {string} secret The shared secret.
 * @returns {string}
 */
export const presenceReceipt = ({iss, sub, room, now}, secret) => {
    const iat = Math.floor(now);
    const payload = {};
    if (typeof iss === 'string' && iss !== '') {
        payload.iss = iss;
    }
    Object.assign(payload, {aud: RECEIPT_AUDIENCE, vrroom: RECEIPT_PURPOSE, sub, room, iat, exp: iat + RECEIPT_LIFETIME,
        v: TOKEN_VERSION});
    return sign(payload, secret);
};

/**
 * Whether a value is an integer number of seconds.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isSeconds = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * Whether a display name is acceptable: 1..100 code points, no control characters below U+0020.
 *
 * @param {*} name
 * @returns {boolean}
 */
const isName = (name) => {
    if (typeof name !== 'string') {
        return false;
    }
    const points = [...name];
    if (points.length < 1 || points.length > 100) {
        return false;
    }
    return points.every((point) => point.codePointAt(0) >= 0x20);
};

/**
 * Verify a token. The checks run in the order of the build contract §3.2; the first failure
 * decides. Never throws.
 *
 * @param {*} token
 * @param {string} secret
 * @param {{purpose: string, issuers: string[], now: number, maxLifetime?: number}} options
 *     purpose 'join' or 'test'; now in unix seconds.
 * @returns {{ok: true, claims: Object}|{ok: false, code: number, why: string}} why names the failed
 *     check for the log (one of REFUSAL_REASONS), never anything from the token.
 */
export const verify = (token, secret, {purpose, issuers, now, maxLifetime}) => {
    const fail = (code, why) => ({ok: false, code, why});
    try {
        // 1. Shape.
        if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) {
            return fail(UNAUTHORISED, 'shape');
        }
        const parts = token.split('.');
        if (parts.length !== 3 || !parts.every((part) => PART.test(part))) {
            return fail(UNAUTHORISED, 'shape');
        }
        // 2. Header.
        const header = decodePart(parts[0]);
        if (!header || header.alg !== 'HS256' || (header.typ !== undefined && header.typ !== 'JWT') ||
                Object.hasOwn(header, 'crit')) {
            return fail(UNAUTHORISED, 'shape');
        }
        // 3. Signature.
        const expected = mac(parts[0] + '.' + parts[1], secret);
        const given = Buffer.from(parts[2], 'base64url');
        if (given.length !== expected.length || !timingSafeEqual(given, expected) ||
                given.toString('base64url') !== parts[2]) {
            return fail(UNAUTHORISED, 'signature');
        }
        // 4. Issuer.
        const claims = decodePart(parts[1]);
        if (!claims || typeof claims.iss !== 'string') {
            return fail(UNAUTHORISED, 'claims');
        }
        const iss = stripSlashes(claims.iss);
        if (!issuers.includes(iss)) {
            return fail(FORBIDDEN, 'issuer');
        }
        // 5. Audience, purpose, version.
        const audok = claims.aud === AUDIENCE || (Array.isArray(claims.aud) && claims.aud.includes(AUDIENCE));
        if (!audok || typeof purpose !== 'string' || claims.vrroom !== purpose || claims.v !== TOKEN_VERSION) {
            return fail(UNAUTHORISED, 'purpose');
        }
        // 6. Purpose-specific claims.
        const result = {iss, iat: claims.iat, nbf: claims.nbf, exp: claims.exp};
        if (purpose === 'join') {
            if (typeof claims.sub !== 'string' || !PEER_ID.test(claims.sub) ||
                    typeof claims.room !== 'string' || !ROOM_ID.test(claims.room) ||
                    !isName(claims.name) || (claims.kind !== 'attempt' && claims.kind !== 'preview') ||
                    !Number.isInteger(claims.max) || claims.max < 2 || claims.max > 100) {
                return fail(UNAUTHORISED, 'claims');
            }
            // present: Moodle signs it only for someone who may present (mod/vrroom:present); anything but true is
            // false, so an older token (without it) admits a peer who may not present.
            // moderate: likewise, signed only for someone with mod/vrroom:moderate; only such a peer's teacher actions
            // (moderate1) are relayed. teachermute and onetoone are the activity's settings: moderators may mute
            // each other only when teachermute is true; onetoone false turns one-to-one talk off (an older
            // token without it allows them, the setting's default). receipts: a Moodle client that forwards presence
            // receipts asks for them (present1); anything but true is false, so an older client gets none. rules: a
            // Moodle client whose codec knows let-throughs asks for rule1, likewise.
            Object.assign(result, {sub: claims.sub, room: claims.room, name: claims.name, kind: claims.kind,
                max: claims.max, present: claims.present === true, moderate: claims.moderate === true,
                teachermute: claims.teachermute === true, onetoone: claims.onetoone !== false,
                receipts: claims.receipts === true, rules: claims.rules === true});
        } else if (purpose === 'test') {
            if (typeof claims.nonce !== 'string' || !NONCE.test(claims.nonce)) {
                return fail(UNAUTHORISED, 'claims');
            }
            result.nonce = claims.nonce;
        } else {
            return fail(UNAUTHORISED, 'purpose');
        }
        // 7. Times.
        const lifetime = Number.isInteger(maxLifetime) ? maxLifetime : MAX_LIFETIME[purpose];
        if (!isSeconds(claims.iat) || !isSeconds(claims.nbf) || !isSeconds(claims.exp) ||
                !Number.isFinite(now) || claims.nbf > now + LEEWAY || claims.iat > now + LEEWAY ||
                claims.exp <= now || claims.exp - claims.iat > lifetime) {
            return fail(UNAUTHORISED, isSeconds(claims.exp) && Number.isFinite(now) && claims.exp <= now ? 'expired' : 'times');
        }
        return {ok: true, claims: Object.freeze(result)};
    } catch (e) {
        return fail(UNAUTHORISED, 'shape');
    }
};
