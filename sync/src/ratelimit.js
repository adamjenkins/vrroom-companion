// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: token-bucket rate limits (time injected, so tests control the clock).

/**
 * Per-session limits (build contract §6.6): rate per second and burst. Op frames of the sculpting
 * extension take from `op` instead of `all` (60 per second, burst 120); `replay` limits replay
 * requests, each of which may send up to the whole op ring.
 *
 * World messages ("world1": state frames whose decoded message has t 'w') take from `world` instead of
 * `state`: a browser that drives a scene sends snapshots and changes at 10 Hz and a holder sends 'hold'
 * intents at about 15 Hz, so up to about 20 a second, with bursts when a large snapshot goes out in parts
 * (30 per second, burst 60). Every frame also takes from `all`, which was 40/s for poses (20/s) and states:
 * it is 80/s, burst 160, so that poses at 20/s, world messages at 30/s, states, pings and auth all fit
 * with room to spare.
 *
 * A state that carries a new poke ("poke1": its pk.n differs from the last poke relayed from that session) also takes
 * from `poke` (4 per second, burst 4); when it is empty the whole state is dropped, as for any state over its limit.
 *
 * Addressed messages ("message1", t 'm') take from `message` (1 per second, burst 3) and teacher actions
 * ("moderate1", t 'x') from `moderate` (2 per second, burst 5), and one-to-one talk requests ("onetoone1", t 'o')
 * from `onetoone` (1 per second, burst 3), instead of `state`; over the limit they are dropped.
 */
export const LIMITS = Object.freeze({
    all: Object.freeze({rate: 80, burst: 160}),
    pose: Object.freeze({rate: 20, burst: 20}),
    state: Object.freeze({rate: 4, burst: 8}),
    world: Object.freeze({rate: 30, burst: 60}),
    poke: Object.freeze({rate: 4, burst: 4}),
    message: Object.freeze({rate: 1, burst: 3}),
    moderate: Object.freeze({rate: 2, burst: 5}),
    onetoone: Object.freeze({rate: 1, burst: 3}),
    auth: Object.freeze({rate: 0.1, burst: 1}),
    ping: Object.freeze({rate: 1, burst: 2}),
    op: Object.freeze({rate: 60, burst: 120}),
    replay: Object.freeze({rate: 1, burst: 5}),
});

/** Challenge limit of each site (its validly signed tests only): 10 per minute, burst 10. */
export const CHALLENGE_LIMIT = Object.freeze({rate: 10 / 60, burst: 10});

/** Dropped frames (all-frames bucket) within ABUSE_WINDOW_MS that end the session. */
export const ABUSE_DROPS = 400;

/** Window for ABUSE_DROPS. */
export const ABUSE_WINDOW_MS = 10000;

/**
 * Create a token bucket that starts full.
 *
 * @param {number} rate Tokens added per second.
 * @param {number} burst Capacity.
 * @param {number} now Current time in ms.
 * @returns {{take: function(number): boolean}} take(now) removes one token, false when empty.
 */
export const createBucket = (rate, burst, now) => {
    let tokens = burst;
    let last = now;
    return {
        take(time) {
            const elapsed = Math.max(0, time - last) / 1000;
            last = Math.max(last, time);
            tokens = Math.min(burst, tokens + elapsed * rate);
            if (tokens >= 1) {
                tokens -= 1;
                return true;
            }
            return false;
        },
    };
};

/**
 * Count events in a sliding window.
 *
 * @param {number} limit More than this many events within the window means abuse.
 * @param {number} windowms Window length in ms.
 * @returns {{add: function(number): boolean}} add(now) records one event and returns true when
 *     more than `limit` events happened within the window.
 */
export const createAbuseCounter = (limit = ABUSE_DROPS, windowms = ABUSE_WINDOW_MS) => {
    const times = [];
    return {
        add(time) {
            times.push(time);
            while (times.length > 0 && times[0] <= time - windowms) {
                times.shift();
            }
            if (times.length > limit + 1) {
                times.splice(0, times.length - limit - 1);
            }
            return times.length > limit;
        },
    };
};

/**
 * The set of per-session buckets.
 *
 * @param {number} now Current time in ms.
 * @returns {{all: Object, pose: Object, state: Object, world: Object, poke: Object, message: Object,
 *     moderate: Object, onetoone: Object, auth: Object, ping: Object, op: Object,
 *     replay: Object}}
 */
export const createSessionLimits = (now) => {
    const buckets = {};
    for (const [name, limit] of Object.entries(LIMITS)) {
        buckets[name] = createBucket(limit.rate, limit.burst, now);
    }
    return buckets;
};
