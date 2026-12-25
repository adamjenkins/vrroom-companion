// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: wire protocol 'vrroom-sync.1', server side (client frame parser, server frame builders).

import {MAX_OP_DATA} from './sculptcodec.js';

/** WebSocket subprotocol of this protocol version. */
export const SUBPROTOCOL = 'vrroom-sync.1';

/** Protocol version number (in welcome and the health answer). */
export const PROTOCOL_VERSION = 1;

/** Server version string. */
export const SERVER_VERSION = '0.2.5';

/**
 * Optional features this server supports, announced in welcome and in the admin challenge. Clients
 * must ignore names they do not know. 'hands1': poses may carry the gesture key g; 'seats1': poses may
 * carry the seat key s; 'slides1': states may carry the slide key sl; 'actors1': poses may carry the shared actors
 * key a; 'exhibit1': states may carry the exhibits key ex (src/codec.js); 'floor1': states may carry a raised hand (hd)
 * and a presenter's floor and questions record (qa), which receivers take only from a presenter; 'dance1': states may
 * carry the move being danced (dn); 'goal1': states may carry the floor point someone walks to (wg); 'world1': a state
 * frame may carry a world message instead ({t: 'w', sc, n, ...}, src/codec.js, at most 1800 bytes: the shared bodies,
 * holds, shared state, characters and intents of a scene), which is relayed to the others (or to `to`) under its own
 * rate limit and never stored as the sender's state, so a late joiner's welcome keeps the last plain state; 'fly1':
 * states may carry how someone flies (fm: 'fly' or 'noclip'); 'poke1': states may carry the last poke someone gave
 * (pk: target, where, which way, when, counter, bubble), a new one (a new counter) at most 4 a second (LIMITS.poke);
 * 'follow1': states may carry whom someone follows (fl) and who may not follow them (nf); 'message1': a state frame
 * addressed with `to` may carry a message to that one person ({t: 'm', to, x, n}), never broadcast or stored;
 * 'moderate1': a state frame may carry a teacher action ({t: 'x', do, ...}), relayed only from a peer whose token
 * says moderate, with mute and remove enforced here (src/rooms.js moderate()); 'onetoone1': an addressed state frame
 * may carry a one-to-one talk request ({t: 'o', do, to, n}) to that one person, and states may carry the talk
 * partner (ot); both are dropped when the sender's token says the activity has one-to-one talk off. The two
 * partners' browsers keep their audio between them with LiveKit's publisher-side subscription permissions;
 * 'group1': states may carry the group talk orb the person is in (go), relayed like any other state key; the members'
 * browsers keep the group's audio among them the same way.
 *
 * PRESENT_FEATURE and RULE_FEATURE are not in this list: they are announced per session (see below), never in health or
 * the challenge.
 */
export const FEATURES = Object.freeze(['hands1', 'seats1', 'slides1', 'actors1', 'exhibit1', 'floor1', 'dance1', 'goal1',
    'world1', 'fly1', 'poke1', 'follow1', 'message1', 'moderate1',
    'onetoone1', 'group1']);

/**
 * 'present1', opt-in per session: only a session whose verified join token carries receipts: true (a Moodle client that
 * forwards them) gets it added to its own welcome's features, and only such a session of a peer of kind 'attempt' gets
 * present frames ({t: 'present', receipt}): soon after it joins, then every PRESENT_EVERY_MS (src/session.js). A
 * receipt is signed with the shared secret (src/jwt.js presenceReceipt); the browser hands it to Moodle as proof,
 * witnessed by this server, that the person was in that room at that time. Preview peers get none. A session without
 * the claim sees the 16 features above and no new frame type, so an older client is never broken by it.
 */
export const PRESENT_FEATURE = 'present1';

/**
 * 'rule1', opt-in per session: only a session whose verified join token carries rules: true (a Moodle client whose
 * codec knows let-throughs) gets it added to its own welcome's features. A let-through ({t: 'r', do: 'clear', to,
 * r, n}) is a state message addressed to one person: relayed only from a session that asked for rule1, only to the
 * person it names, in the sender's room, never stored or broadcast (src/session.js). The receiving browser checks that
 * the sender stands at the rule's role-play place. A session without the claim sees the features it saw before.
 */
export const RULE_FEATURE = 'rule1';

/** Largest frame accepted from a client, in bytes. */
export const MAX_FRAME = 4096;

/** Largest token in hello/auth, in characters. */
export const MAX_TOKEN = 3000;

/**
 * Largest codec string in pose/state frames, in characters. A world message (codec LIMITS.world, 1800 bytes) fits; inside
 * the frame JSON escaping at most doubles d (each '"' or '\\' becomes two characters; non-ASCII is sent as is), so a
 * state frame stays below 2 * 1800 + 60 bytes, within MAX_FRAME.
 */
export const MAX_DATA = 2048;

/** Largest app-level ping number. */
export const MAX_PING = 2147483647;

/** Largest op frame accepted from a client, in bytes (sculpting extension). */
export const MAX_OP_FRAME = 2048;

/** Largest op string in an op frame, in characters (sculpting extension). */
export const MAX_OP = MAX_OP_DATA;

/** Largest replay start (a room's op sequence number never exceeds it). */
export const MAX_REPLAY_FROM = Number.MAX_SAFE_INTEGER;

/** Largest ops frame of a replay, in bytes (sculpting extension). */
export const MAX_REPLAY_FRAME = 512 * 1024;

/** Start of a live ops frame; entries (opEntry strings, comma-separated) and OPS_END follow. */
export const OPS_START = '{"t":"ops","ops":[';

/** Start of a replay ops frame. */
export const REPLAY_START = '{"t":"ops","r":1,"ops":[';

/** End of an ops frame. */
export const OPS_END = ']}';

/** Close codes (build contract §2.4). */
export const CLOSE = Object.freeze({
    NORMAL: 1000,
    GOING_AWAY: 1001,
    TOO_BIG: 1009,
    PROTOCOL: 4000,
    HELLO_TIMEOUT: 4001,
    SLOW: 4008,
    UNAUTHORISED: 4401,
    FORBIDDEN: 4403,
    REPLACED: 4409,
    EXPIRED: 4410,
    REMOVED: 4412,
    RATE: 4429,
    FULL: 4503,
    BUSY: 4504,
});

/** Reasons in a leave frame. */
export const LEAVE_REASONS = Object.freeze(['left', 'timeout', 'replaced', 'expired', 'removed']);

/** Codes in an error frame. */
export const ERROR_CODES = Object.freeze(['auth', 'ratelimited', 'protocol', 'full', 'busy']);

/** Peer id shape. */
const PEER_ID = /^[0-9a-f]{32}$/;

/**
 * Whether a value is a peer id (32 lowercase hex characters).
 *
 * @param {*} value
 * @returns {boolean}
 */
export const isPeerId = (value) => typeof value === 'string' && PEER_ID.test(value);

/** Result of parseClient for a well-formed frame with an unknown type. */
export const UNKNOWN = 'unknown';

/**
 * Parse a frame received from a client.
 *
 * @param {Buffer|string} data
 * @param {boolean} isBinary
 * @returns {Object|null|string} A fresh frame object rebuilt from known keys; null when malformed
 *     (binary, not JSON, not an object, missing or invalid fields); UNKNOWN for an unknown `t`.
 */
export const parseClient = (data, isBinary) => {
    if (isBinary) {
        return null;
    }
    const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : null;
    if (text === null) {
        return null;
    }
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > MAX_FRAME) {
        return null;
    }
    let frame;
    try {
        frame = JSON.parse(text);
    } catch (e) {
        return null;
    }
    if (frame === null || typeof frame !== 'object' || Array.isArray(frame) || typeof frame.t !== 'string') {
        return null;
    }
    switch (frame.t) {
        case 'hello':
        case 'auth':
            if (typeof frame.token !== 'string' || frame.token.length < 1 || frame.token.length > MAX_TOKEN) {
                return null;
            }
            return {t: frame.t, token: frame.token};
        case 'pose':
            if (typeof frame.d !== 'string' || frame.d.length > MAX_DATA) {
                return null;
            }
            return {t: 'pose', d: frame.d};
        case 'state':
            if (typeof frame.d !== 'string' || frame.d.length > MAX_DATA) {
                return null;
            }
            if (frame.to !== undefined && frame.to !== null && frame.to !== '') {
                if (!isPeerId(frame.to)) {
                    return null;
                }
                return {t: 'state', d: frame.d, to: frame.to};
            }
            return {t: 'state', d: frame.d};
        case 'ping':
            if (!Number.isInteger(frame.n) || frame.n < 0 || frame.n > MAX_PING) {
                return null;
            }
            return {t: 'ping', n: frame.n};
        case 'leave':
            return {t: 'leave'};
        case 'op':
            if (bytes > MAX_OP_FRAME || typeof frame.d !== 'string' || frame.d.length < 1 || frame.d.length > MAX_OP) {
                return null;
            }
            return {t: 'op', d: frame.d};
        case 'replay':
            if (!Number.isSafeInteger(frame.from) || frame.from < 0 || frame.from > MAX_REPLAY_FROM) {
                return null;
            }
            return {t: 'replay', from: frame.from};
        default:
            return UNKNOWN;
    }
};

/**
 * A peer as sent to clients.
 *
 * @param {{sub: string, name: string, kind: string, present?: boolean, moderate?: boolean}} peer
 * @returns {{p: string, name: string, kind: string, present?: true, moderate?: true}}
 */
const peerInfo = (peer) => Object.assign({p: peer.sub, name: peer.name, kind: peer.kind},
    // Only someone whose Moodle token says they may present carries present (browsers take a presenter's floor,
    // questions, slides and exhibits from them); left out otherwise, so older clients see the same frame. moderate
    // likewise (moderate1: browsers take teacher actions only from such a peer, and the relay passes on no other's).
    peer.present === true ? {present: true} : {}, peer.moderate === true ? {moderate: true} : {});

/**
 * welcome frame.
 *
 * @param {{self: Object, max: number, peers: Object[], exp: number, posehz: number,
 *     sculpt: ({epoch: string, seq: number}|undefined), receipts: (boolean|undefined), rules: (boolean|undefined)}} data
 *     self and peers are peer
 *     objects ({sub, name, kind, state}); sculpt is the room instance's op epoch and sequence number
 *     (left out of the frame when not given); receipts true adds PRESENT_FEATURE and rules true RULE_FEATURE to this
 *     welcome's features only.
 * @returns {string}
 */
export const welcome = ({self, max, peers, exp, posehz, sculpt, receipts, rules}) => {
    const frame = {
        t: 'welcome',
        protocol: PROTOCOL_VERSION,
        server: SERVER_VERSION,
        self: peerInfo(self),
        room: {max},
        peers: peers.map((peer) => Object.assign(peerInfo(peer), {s: peer.state || null})),
        exp,
        posehz,
        features: [...FEATURES, ...(receipts === true ? [PRESENT_FEATURE] : []), ...(rules === true ? [RULE_FEATURE] : [])],
    };
    if (sculpt) {
        frame.sculpt = {epoch: sculpt.epoch, seq: sculpt.seq};
    }
    return JSON.stringify(frame);
};

/**
 * join frame.
 *
 * @param {Object} peer
 * @returns {string}
 */
export const join = (peer) => JSON.stringify({t: 'join', peer: peerInfo(peer)});

/**
 * leave frame.
 *
 * @param {string} p Peer id.
 * @param {string} r One of LEAVE_REASONS.
 * @returns {string}
 */
export const leave = (p, r) => JSON.stringify({t: 'leave', p, r});

/**
 * poses frame.
 *
 * @param {Array<Array<string>>} b [[peer id, pose codec string], …]
 * @returns {string}
 */
export const poses = (b) => JSON.stringify({t: 'poses', b});

/**
 * state frame.
 *
 * @param {string} p Peer id.
 * @param {string} d State codec string.
 * @returns {string}
 */
export const state = (p, d) => JSON.stringify({t: 'state', p, d});

/**
 * authok frame.
 *
 * @param {number} exp New session expiry (unix seconds).
 * @returns {string}
 */
export const authok = (exp) => JSON.stringify({t: 'authok', exp});

/**
 * pong frame.
 *
 * @param {number} n
 * @returns {string}
 */
export const pong = (n) => JSON.stringify({t: 'pong', n});

/**
 * present frame (present1, only to a session that opted in): a presence receipt for the one peer it is sent to.
 *
 * @param {string} receipt The signed receipt (src/jwt.js presenceReceipt).
 * @returns {string}
 */
export const present = (receipt) => JSON.stringify({t: 'present', receipt});

/**
 * error frame.
 *
 * @param {string} code One of ERROR_CODES.
 * @returns {string}
 */
export const error = (code) => JSON.stringify({t: 'error', code});

/**
 * One entry of an ops frame, serialised: {n, p, d}.
 *
 * @param {number} n Op sequence number in the room.
 * @param {string} p Peer id of the sender (the op's author).
 * @param {string} d Op string (checked by sculptcodec).
 * @returns {string}
 */
export const opEntry = (n, p, d) => JSON.stringify({n, p, d});

/**
 * ops frame from serialised entries.
 *
 * @param {string[]} entries opEntry strings, in sequence order.
 * @param {boolean} [replay] Whether the frame answers a replay (adds r: 1).
 * @returns {string}
 */
export const ops = (entries, replay = false) => (replay ? REPLAY_START : OPS_START) + entries.join(',') + OPS_END;

/**
 * replayed frame: the replay is complete up to seq; live ops follow.
 *
 * @param {number} seq The room's op sequence number.
 * @returns {string}
 */
export const replayed = (seq) => JSON.stringify({t: 'replayed', seq});

/**
 * gap frame: the ring no longer holds op from + 1.
 *
 * @param {number} from The replay start the client asked for (or reached).
 * @param {number} first Oldest sequence number held, or seq + 1 when the ring is empty.
 * @returns {string}
 */
export const gap = (from, first) => JSON.stringify({t: 'gap', from, first});
