// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: diagnostics — rate-limited log lines for refused connections, and the service status shown by
// /healthz and the admin challenge.

/** Reasons of a join_refused line (token checks from jwt.js, then the connection and room checks). */
export const REFUSAL_REASONS = Object.freeze(['shape', 'signature', 'issuer', 'purpose', 'claims', 'expired', 'times',
    'origin', 'subprotocol', 'protocol', 'full', 'busy']);

/** A reason is logged at most once per this window; the next line says how many were left out. */
export const REFUSAL_WINDOW_MS = 60000;

/** LiveKit states: off (voice not set up), incomplete (some of URL, key, secret), unknown (not probed yet),
 * ok, unauthorised (key or secret refused), unreachable (no answer or a server error). */
export const LIVEKIT_STATES = Object.freeze(['off', 'incomplete', 'unknown', 'ok', 'unauthorised', 'unreachable']);

/** LiveKit states that make the service 'degraded': rooms work, voice does not. */
const DEGRADED = Object.freeze(['incomplete', 'unauthorised', 'unreachable']);

/**
 * Create the refusal log. Each (event, reason) pair is written at most once per window, at level warn,
 * with the number of the same refusals left out since the previous line. Never logs names, ids,
 * addresses or tokens (the logger would drop them anyway).
 *
 * @param {Object} log Logger (src/log.js).
 * @param {function(): number} now Clock in ms.
 * @param {number} [windowms]
 * @returns {{report: function(string, string): void}}
 */
export const createRefusalLog = (log, now, windowms = REFUSAL_WINDOW_MS) => {
    /** @type {Map<string, {at: number, suppressed: number}>} */
    const seen = new Map();
    return Object.freeze({
        report(event, reason) {
            const why = REFUSAL_REASONS.includes(reason) || reason === 'malformed' ? reason : 'other';
            const key = event + '\n' + why;
            const time = now();
            const entry = seen.get(key);
            if (entry && time - entry.at < windowms) {
                entry.suppressed += 1;
                return;
            }
            log.warn(event, {reason: why, suppressed: entry ? entry.suppressed : 0});
            seen.set(key, {at: time, suppressed: 0});
        },
    });
};

/**
 * The service status.
 *
 * @param {Object} data
 * @param {string} data.livekit One of LIVEKIT_STATES.
 * @param {number} data.startedAt ms.
 * @param {number} data.now ms.
 * @returns {{status: string, livekit: string, uptime: number}} status 'ok' or 'degraded'.
 */
export const serviceStatus = ({livekit, startedAt, now}) => ({
    status: DEGRADED.includes(livekit) ? 'degraded' : 'ok',
    livekit,
    uptime: Math.max(0, Math.floor((now - startedAt) / 1000)),
});
