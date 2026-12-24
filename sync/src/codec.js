// Copied verbatim from moodle-mod_vrroom runtime/builtin/amd/src/live/codec.js (2026-12-24, mod_vrroom 2d1d4631: hands1, seats1, slides1, actors1, exhibit1, floor1, dance1, goal1, world1, fly1, poke1, follow1, message1, moderate1, onetoone1, group1, rule1, the state's rd, rl, hc and ft and the pose's pt).
// Keep both copies identical: vrroom-sync relays only what the browsers' decoder accepts (test/protocol.test.js).
// SPDX-License-Identifier: GPL-3.0-or-later
// This file is part of Moodle - https://moodle.org/
//
// Moodle is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// Moodle is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with Moodle.  If not, see <https://www.gnu.org/licenses/>.

/**
 * Encoder and validator of live-room data-channel messages.
 *
 * pose  {t: 'p', q, ts, sc, m, h, l, r}: q sequence 0..2^31-1, ts sender clock in ms, sc scene id,
 *       m '3d'|'vr'|'mr'|'ar', h head and l/r hands (or null) as [x, y, z, qx, qy, qz, qw] in
 *       room coordinates; positions |v| <= 1000 with 3 decimals, quaternion components in
 *       [-1.01, 1.01] with 4 decimals, normalised on decode. Hands are in a grip-space frame: -Z
 *       along the index finger, +Y out of the back of the hand. Optional g [lg, la, rg, ra]
 *       ("hands1"): per hand a gesture code (GESTURES; any other value reads as 0, open) and a
 *       trigger amount 0..1 with 2 decimals; kept only when m is 'vr', 'mr' or 'ar' and at least
 *       one hand is there, an absent hand's pair is 0, 0, and a g that is not an array of four is
 *       left out (the pose itself still counts). Optional s ("seats1"): the seat the sender sits on, its
 *       number in the room's seats list (1..MAX_SEAT; 0 or anything else is left out: standing).
 *       Optional a ("actors1"): the room's shared actors (creatures, later characters), sent only by the
 *       browser that drives them: up to MAX_ACTORS entries [k, x, y, z, yaw, st], k the actor's key
 *       (ACTOR_KEY), x/y/z its feet in room coordinates (|v| <= 1000, 2 decimals), yaw in degrees
 *       (integer, -180..180), st what it does (an integer 0..MAX_ACTOR_STATE, the creature's STATES
 *       index; of a character characters.js STATES, or rounds.js STOP_STATE and the number of the point of its round it does
 *       something at, which an older browser shows as standing); a bad entry is left out, and so is a with none left.
 *       Optional pt ("pointer1", rods stage 3): the point a desktop or phone person shows with the pointer, [x, y, z] in
 *       room coordinates (|v| <= 1000, 3 decimals); kept only when m is '3d' (a headset shows its hand's ray), left
 *       out when not pointing. Older browsers drop it (a pose is rebuilt from its known keys).
 *       At most 1024 bytes.
 * state {t: 's', m: '3d'|'vr'|'mr'|'ar'|'list', sc: scene id or '', mic: 'off'|'on'|'muted'[, cam: true]
 *       [, sl: {s, p}][, ex: [...]]}. cam is there only while the sender's camera is on (older browsers leave
 *       it out, which reads as off). rd: true from a teacher previewing who is ready to drive the room (live/driver).
 *       rl: the role the sender holds by the server's word (a role id), so the others ask the server again.
 *       hc: the piece (a body key) the sender's hands are on, helping someone else carry it (heavy.js).
 *       sl ("slides1"): the slide the sender last showed on a screen, s the screen
 *       slot's name, p the page 1..MAX_PAGE; anything else is left out.
 *       ex ("exhibit1"): up to MAX_EXHIBITS records of the exhibits the sender last changed, each
 *       {i: the placed exhibit's id, n: the sender's change counter (0..2^31-1), t: [phase, rate, t0] (the
 *       exhibit's clock: phase seconds 0..3600 and rate -16..16 to 3 decimals, t0 the sender's clock in ms, an
 *       integer 0..1e13), l: the layers shown (a bit mask 0..255), h: the highlighted part (-1..MAX_PART),
 *       m: the marker last jumped to (-1..MAX_MARKER), and optionally p: the cutting plane's offset in metres
 *       (|p| <= 40, 3 decimals; null or absent: not cut), a: how far apart it is exploded (0..1, 3 decimals),
 *       x: the layers seen through (a bit mask 0..255)}; a bad record is left out, and so is ex with none left.
 *       At most 512 bytes.
 *       The person menu (0.2.6) adds fl ("follow1": the peer id followed), nf ("follow1": at most MAX_UNFOLLOW peer
 *       ids told to stop following) and ot ("onetoone1": the one-to-one talk partner; a talk is where two name each
 *       other); go ("group1": the id of the orb whose group talk this person is in; a group is everyone with the same
 *       sc and go).
 * message (on the state channel, "message1", 0.2.6) {t: 'm', to: peer id, x: text (1..MAX_MESSAGE characters),
 *       n}: sent to that person only. At most 1400 bytes (LIMITS.message).
 * teacher's action (on the state channel, "moderate1", 0.2.6) {t: 'x', do: a MODERATE_ACTIONS key[, to: peer id for
 *       mute, unmute and remove][, sc: scene id for bring and follow][, at: [x, y, z] for bring], n}: taken only from
 *       a moderator (the server's roster says so).
 * one-to-one talk (on the state channel, "onetoone1", 0.2.6) {t: 'o', do: 'invite'|'accept'|'decline'|'end', to:
 *       peer id, n}: sent to that person only.
 * let through (on the state channel, "rule1", 0.2.8) {t: 'r', do: 'clear', to: peer id, r: [house rule ids (1..MAX_RULES)],
 *       n}: a student at a house rule's role-play place lets that person through; sent to that person only, who takes
 *       it only while the sender stands at such a place.
 * world (on the state channel, "world1", 0.2.6) {t: 'w', sc: scene id, n: the sender's counter (0..2^31-1)
 *       [, f: 1 the last message of a full snapshot (alone, or with its last bodies)][, aw: 1 the sender stops
 *       driving now (its tab is hidden, its headset off or its frames too slow): the others pass it over at once]
 *       [, pt: [part, parts] (0 <= part < parts <= MAX_WORLD_PARTS)]
 *       [, b: bodies [[k, x, y, z, qx, qy, qz, qw, sl]]: k a body key (BODY_KEY: a thing's id, '#' and the copy's
 *       number for a set), positions |v| <= 1000 with 3 decimals, a quaternion normalised with 4 decimals, sl 1 when
 *       it sleeps, else 0; at most MAX_WORLD_LIST][, h: holds [[k, holder peer id]] (the whole list; a list too long
 *       for one message is sent in parts, each with pt, and taken when the last part arrives)]
 *       [, s: shared state {key: value} (WORLD_KEY keys, values true/false, integers |v| <= 1e9, or text of at most
 *       64 characters; at most MAX_WORLD_STATE; in parts with pt like h)]
 *       [, c: characters [[k, yaw (integer degrees -180..180), face (the peer id
 *       it looks at, '' nobody), gesture ('' none, else a word)]]]
 *       [, i: intents [[verb, ...]]: ['grab', k], ['drop', k, vx, vy, vz] (|v| <= 50 m/s, 2 decimals),
 *       ['put', k, x, y, z, qx, qy, qz, qw] (put down there), ['hold', k, x, y, z, qx, qy, qz, qw],
 *       ['pour', k], ['talk', k, 1|0], ['set', key, value], ['reset']; at most MAX_WORLD_LIST].
 *       Bad entries are left out, and so is a list with none left. At most 1800 bytes (LIMITS.world), so that it fits
 *       a companion's state frame (2048 characters); a larger snapshot is sent in parts. Sent only where the
 *       transport has "world1": an older companion counts it as malformed.
 *
 * Anything else encodes and decodes to null. Messages come from other people's browsers: decode
 * rebuilds every message from known keys only.
 *
 * Dependency-free ES module (no imports) so that both grunt (AMD build) and node --test load it.
 *
 * @module     vrroomruntime_builtin/live/codec
 * @copyright  2026 Adam Jenkins <adam@wisecat.net>
 * @license    http://www.gnu.org/copyleft/gpl.html GNU GPL v3 or later
 */

/** Size limits in bytes and the coordinate bound in metres. */
export const LIMITS = Object.freeze({pose: 1024, state: 512, world: 1800, message: 1400, maxcoord: 1000});

/** Longest message to one person ("message1"), in characters. */
export const MAX_MESSAGE = 280;

/** Most people in a "stop following me" list ("follow1"). */
export const MAX_UNFOLLOW = 8;

/** What a teacher may do to the room ("moderate1"); to: whether the action names one person. */
export const MODERATE_ACTIONS = Object.freeze({bring: false, mute: true, unmute: true, remove: true, follow: false,
    unfollow: false});

/** Largest sequence number. */
const MAX_SEQ = 2147483647;

/** Largest absolute quaternion component accepted before normalisation. */
const MAX_QUAT = 1.01;

/** Hand gesture codes in a pose's g ("hands1"). */
export const GESTURES = Object.freeze({open: 0, point: 1, grip: 2, pinch: 3});

/** Largest gesture code. */
const MAX_GESTURE = 3;

/** Most actors in one pose (the actors1 key a): up to 6 creatures and 6 patrolling characters. */
export const MAX_ACTORS = 12;

/** Largest actor state code. */
export const MAX_ACTOR_STATE = 31;

/** An actor's key. */
export const ACTOR_KEY = /^[a-z0-9][a-z0-9-]{0,23}$/;

/** Largest seat number in a pose's s ("seats1"): a room declares at most 400 seats. */
export const MAX_SEAT = 400;

/** Largest page in a state's sl ("slides1"). */
export const MAX_PAGE = 1000;

/** Most exhibit records in a state's ex ("exhibit1"). */
export const MAX_EXHIBITS = 3;

/** Most numbers of an exhibit record's simulation (v: start, accumulators, parameter values). */
export const MAX_SIM = 16;

/** Largest part index and marker index of an exhibit record (package_reader MAX_PARTS, MAX_MARKERS). */
export const MAX_PART = 63;
export const MAX_MARKER = 19;

/** Most entries in one list of a world message (bodies, holds, characters, intents). */
export const MAX_WORLD_LIST = 64;

/** Most shared state keys in one world message. */
export const MAX_WORLD_STATE = 64;

/** Most parts of one world snapshot. */
export const MAX_WORLD_PARTS = 999;

/** A body's key in a world message: a thing's id (scene_validator ID_PATTERN), and '#' and a set copy's number. */
export const BODY_KEY = /^[A-Za-z0-9_-]{1,64}(#[0-9]{1,5})?$/;

/** A shared state key: a kind, a colon and an id ('plate:tub', 'door:gate', 'obj:fill-the-tub'). */
export const WORLD_KEY = /^[a-z]{1,12}:[A-Za-z0-9_#-]{1,70}$/;

/** A peer id (the mesh's and the companion's: as a presenter's floor record names one). */
const PEER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A character's gesture. */
export const GESTURE_WORD = /^[a-z][a-z0-9_-]{0,23}$/;

/** A placed exhibit's id (scene_validator ID_PATTERN). */
const EXHIBIT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Whether a value is a room item's id (scene_validator ID_PATTERN), such as a group talk orb's.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isItemId = (value) => typeof value === 'string' && EXHIBIT_ID.test(value);

/** @var {RegExp} A dance move's name (live/avatarmotion-lazy MOVES keys). */
const MOVE_NAME = /^[a-z][a-z0-9]{0,23}$/;

/** A screen slot's name (environment_registry SLOT_NAME_PATTERN). */
const SCREEN_PATTERN = /^[a-z0-9][a-z0-9_]{0,59}$/;

/** Pose modes in which hands and gestures are sent. */
const IMMERSIVE_MODES = Object.freeze(['vr', 'mr', 'ar']);

/** Pose modes. */
const POSE_MODES = Object.freeze(['3d', 'vr', 'mr', 'ar']);

/** State modes. */
const STATE_MODES = Object.freeze(['3d', 'vr', 'mr', 'ar', 'list']);

/** Microphone states. */
const MIC_STATES = Object.freeze(['off', 'on', 'muted']);

/**
 * Whether a value is a finite number.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isNumber = (value) => typeof value === 'number' && isFinite(value);

/**
 * Whether a value is a plain (non-array) object.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Round to a number of decimals; never returns -0.
 *
 * @param {number} value
 * @param {number} factor 10 to the power of the decimals.
 * @returns {number}
 */
const round = (value, factor) => {
    const rounded = Math.round(value * factor) / factor;
    return rounded === 0 ? 0 : rounded;
};

/**
 * UTF-8 byte length of a string.
 *
 * @param {string} text
 * @returns {number}
 */
const byteLength = (text) => {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i++;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
};

/**
 * Whether a value is a scene id: 1..36 characters of [A-Za-z0-9_-] (the id rule of
 * mod_vrroom's scene_validator::ID_PATTERN, capped at its MAX_SCENE_ID_LENGTH of 36).
 *
 * @param {*} value
 * @returns {boolean}
 */
export const isSceneId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,36}$/.test(value);

/**
 * Normalise a quaternion [x, y, z, w].
 *
 * @param {*} q
 * @returns {number[]|null} The unit quaternion, or null for anything that is not four finite
 *     numbers with a non-zero length.
 */
export const normaliseQuat = (q) => {
    if (!Array.isArray(q) || q.length !== 4 || !q.every(isNumber)) {
        return null;
    }
    const length = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if (!isFinite(length) || length < 1e-6) {
        return null;
    }
    return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
};

/**
 * Check and normalise a [x, y, z, qx, qy, qz, qw] pose array.
 *
 * @param {*} value
 * @returns {number[]|null} Position unchanged, quaternion normalised; null when invalid.
 */
const checkPose = (value) => {
    if (!Array.isArray(value) || value.length !== 7 || !value.every(isNumber)) {
        return null;
    }
    for (let i = 0; i < 3; i++) {
        if (Math.abs(value[i]) > LIMITS.maxcoord) {
            return null;
        }
    }
    for (let i = 3; i < 7; i++) {
        if (Math.abs(value[i]) > MAX_QUAT) {
            return null;
        }
    }
    const quat = normaliseQuat(value.slice(3, 7));
    if (!quat) {
        return null;
    }
    return [value[0], value[1], value[2], quat[0], quat[1], quat[2], quat[3]];
};

/**
 * Check an optional hand pose: null/undefined stays null, anything else must be a valid pose.
 *
 * @param {*} value
 * @returns {{ok: boolean, pose: (number[]|null)}}
 */
const checkHand = (value) => {
    if (value === null || value === undefined) {
        return {ok: true, pose: null};
    }
    const pose = checkPose(value);
    return {ok: pose !== null, pose: pose};
};

/**
 * Check the optional gestures of a pose.
 *
 * @param {*} value The g of the message.
 * @param {string} mode The pose mode (already checked).
 * @param {number[]|null} left Checked left hand.
 * @param {number[]|null} right Checked right hand.
 * @returns {number[]|null} [lg, la, rg, ra], or null when the pose carries no gestures.
 */
const checkGestures = (value, mode, left, right) => {
    if (!Array.isArray(value) || value.length !== 4 || IMMERSIVE_MODES.indexOf(mode) === -1 || (!left && !right)) {
        return null;
    }
    const code = (v, hand) => (hand && Number.isInteger(v) && v >= 0 && v <= MAX_GESTURE ? v : 0);
    const amount = (v, hand) => (hand && isNumber(v) ? round(Math.min(1, Math.max(0, v)), 100) : 0);
    return [code(value[0], left), amount(value[1], left), code(value[2], right), amount(value[3], right)];
};

/**
 * Round a checked pose for the wire.
 *
 * @param {number[]|null} pose
 * @returns {number[]|null}
 */
const roundPose = (pose) => {
    if (!pose) {
        return null;
    }
    return pose.map((v, i) => round(v, i < 3 ? 1000 : 10000));
};

/**
 * Validate a pose message and rebuild it from its known keys.
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildPose = (message) => {
    if (!isObject(message) || message.t !== 'p') {
        return null;
    }
    if (!Number.isInteger(message.q) || message.q < 0 || message.q > MAX_SEQ) {
        return null;
    }
    if (!Number.isInteger(message.ts) || message.ts < 0 || message.ts > Number.MAX_SAFE_INTEGER) {
        return null;
    }
    if (!isSceneId(message.sc) || POSE_MODES.indexOf(message.m) === -1) {
        return null;
    }
    const head = checkPose(message.h);
    const left = checkHand(message.l);
    const right = checkHand(message.r);
    if (!head || !left.ok || !right.ok) {
        return null;
    }
    const built = {t: 'p', q: message.q, ts: message.ts, sc: message.sc, m: message.m, h: head, l: left.pose, r: right.pose};
    const gestures = checkGestures(message.g, message.m, left.pose, right.pose);
    if (gestures) {
        built.g = gestures;
    }
    if (Number.isInteger(message.s) && message.s >= 1 && message.s <= MAX_SEAT) {
        built.s = message.s;
    }
    const actors = checkActors(message.a);
    if (actors) {
        built.a = actors;
    }
    const point = checkPoint(message);
    if (point) {
        built.pt = point;
    }
    return built;
};

/**
 * The pointer's point of a pose ("pointer1"): [x, y, z] rounded to the millimetre, only from a '3d' sender.
 *
 * @param {Object} message The pose message.
 * @returns {number[]|null}
 */
const checkPoint = (message) => (message.m === '3d' && Array.isArray(message.pt) && message.pt.length === 3
    && message.pt.every((v) => isNumber(v) && Math.abs(v) <= LIMITS.maxcoord) ? message.pt.map((v) => round(v, 1000)) : null);

/**
 * Check the actors of a pose ("actors1"): keep the valid entries, rounded.
 *
 * @param {*} list
 * @returns {Array|null}
 */
const checkActors = (list) => {
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_ACTORS) {
        return null;
    }
    const kept = [];
    list.forEach((entry) => {
        if (!Array.isArray(entry) || entry.length !== 6 || typeof entry[0] !== 'string' || !ACTOR_KEY.test(entry[0])) {
            return;
        }
        const [x, y, z, yaw, st] = entry.slice(1);
        const inside = [x, y, z].every((v) => typeof v === 'number' && Number.isFinite(v)
            && Math.abs(v) <= LIMITS.maxcoord);
        if (!inside || !Number.isInteger(yaw) || yaw < -180 || yaw > 180 || !Number.isInteger(st) || st < 0
                || st > MAX_ACTOR_STATE) {
            return;
        }
        kept.push([entry[0], Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(z * 100) / 100, yaw, st]);
    });
    return kept.length ? kept : null;
};

/**
 * Validate a state message and rebuild it from its known keys.
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildState = (message) => {
    if (!stateHeadOk(message)) {
        return null;
    }
    const built = {t: 's', m: message.m, sc: message.sc, mic: message.mic};
    if (message.cam === true) {
        built.cam = true;
    }
    // Raised hands ("floor1"): hd while this person's hand is up. Keys in the order they have always been sent.
    const optional = {sl: stateSlide(message.sl), ex: buildExhibits(message.ex), hd: message.hd === true || null,
        qa: stateFloor(message.qa), dn: stateDance(message.dn), wg: stateGoal(message.wg), fm: stateFlight(message.fm),
        pk: statePoke(message.pk), fl: isPeerId(message.fl) ? message.fl : null, nf: stateUnfollow(message.nf),
        ft: message.ft === true || null,
        ot: isPeerId(message.ot) ? message.ot : null, go: isItemId(message.go) ? message.go : null,
        rd: message.rd === true || null, rl: isItemId(message.rl) ? message.rl : null,
        hc: typeof message.hc === 'string' && BODY_KEY.test(message.hc) ? message.hc : null};
    Object.keys(optional).forEach((key) => {
        if (optional[key]) {
            built[key] = optional[key];
        }
    });
    return built;
};

/**
 * Whether a state message's type, mode, microphone, scene and camera are valid.
 *
 * @param {*} message
 * @returns {boolean}
 */
const stateHeadOk = (message) => isObject(message) && message.t === 's' && STATE_MODES.indexOf(message.m) !== -1
    && MIC_STATES.indexOf(message.mic) !== -1 && (message.sc === '' || isSceneId(message.sc))
    && (message.cam === undefined || typeof message.cam === 'boolean');

/**
 * A state's slide ("slides1"): the screen slot and the page, or null.
 *
 * @param {*} sl
 * @returns {Object|null}
 */
const stateSlide = (sl) => (isObject(sl) && typeof sl.s === 'string' && SCREEN_PATTERN.test(sl.s)
    && Number.isInteger(sl.p) && sl.p >= 1 && sl.p <= MAX_PAGE ? {s: sl.s, p: sl.p} : null);

/**
 * A presenter's floor record ("floor1"), or null: who has the floor (f, '' for nobody), whether questions are closed
 * (q), a change counter (n) and a hand the presenter lowered (lo, optional). Receivers take it only from presenters.
 *
 * @param {*} qa
 * @returns {Object|null}
 */
const stateFloor = (qa) => {
    if (!isObject(qa) || typeof qa.f !== 'string' || (qa.f !== '' && !EXHIBIT_ID.test(qa.f)) || (qa.q !== 0 && qa.q !== 1)
            || !intWithin(qa.n, 0, 2147483647)) {
        return null;
    }
    const floor = {f: qa.f, q: qa.q, n: qa.n};
    if (typeof qa.lo === 'string' && EXHIBIT_ID.test(qa.lo)) {
        floor.lo = qa.lo;
    }
    return floor;
};

/**
 * A dance ("dance1"), or null: the move's name (m, the receiver plays only a move it knows), when it started on the
 * sender's clock (s, ms) and a counter (n), so the same move twice is two dances.
 *
 * @param {*} dn
 * @returns {Object|null}
 */
const stateDance = (dn) => (isObject(dn) && typeof dn.m === 'string' && MOVE_NAME.test(dn.m) && Number.isFinite(dn.s)
    && dn.s > 0 && dn.s < 1e14 && intWithin(dn.n, 0, 2147483647) ? {m: dn.m, s: Math.round(dn.s), n: dn.n} : null);

/**
 * A walk goal ("goal1"), or null: the floor point [x, z] (m) this person is walking to, so others do not choose the
 * same standing place.
 *
 * @param {*} wg
 * @returns {Object|null}
 */
const stateGoal = (wg) => (isObject(wg) && Number.isFinite(wg.x) && Number.isFinite(wg.z) && Math.abs(wg.x) <= 10000
    && Math.abs(wg.z) <= 10000 ? {x: Math.round(wg.x * 100) / 100, z: Math.round(wg.z * 100) / 100} : null);

/**
 * How this person flies ("fly1", 0.2.6), or null on the ground: 'fly' (walls stop them) or 'noclip' (through walls),
 * the viewer's movement states, so the others can show it (VR avatar's cape and ghost).
 *
 * @param {*} fm
 * @returns {string|null}
 */
const stateFlight = (fm) => (fm === 'fly' || fm === 'noclip' ? fm : null);

/** @var {RegExp} A poke's target: a peer id, or "c:" and a room character's id. */
const POKE_TARGET = /^(?:[A-Za-z0-9_-]{1,64}|c:[A-Za-z0-9_.-]{1,64})$/;

/**
 * A vector of three finite numbers, each within ±limit, rounded to cm (a unit vector to 0.01), or null.
 *
 * @param {*} v
 * @param {number} limit
 * @returns {number[]|null}
 */
const vectorWithin = (v, limit) => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n)
    && Math.abs(n) <= limit) ? v.map((n) => Math.round(n * 100) / 100) : null);

/**
 * The last poke this person gave ("poke1", 0.2.6; VR avatar's poke), or null: its target (p: a peer id, or "c:" and a
 * room character's id), where it hit (at, m, relative to the target's feet, within 3 m), the way it pushed (d, a unit
 * vector), when on the sender's clock (s, ms), a counter (n, so the same poke twice is two) and the bubble shown (b,
 * -1 for none, else 0 to 9).
 *
 * @param {*} pk
 * @returns {Object|null}
 */
const statePoke = (pk) => {
    if (!isObject(pk) || typeof pk.p !== 'string' || !POKE_TARGET.test(pk.p) || !Number.isFinite(pk.s) || pk.s <= 0
            || pk.s >= 1e14 || !intWithin(pk.n, 0, 2147483647) || !intWithin(pk.b, -1, 9)) {
        return null;
    }
    const at = vectorWithin(pk.at, 3);
    const d = vectorWithin(pk.d, 1);
    return at && d ? {p: pk.p, at: at, d: d, s: Math.round(pk.s), n: pk.n, b: pk.b} : null;
};

/**
 * Whether a value is a live peer id.
 *
 * @param {*} value
 * @returns {boolean}
 */
export const isPeerId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);

/**
 * The people told to stop following this person ("follow1", nf), or null: at most MAX_UNFOLLOW peer ids, no repeats.
 *
 * @param {*} nf
 * @returns {string[]|null}
 */
const stateUnfollow = (nf) => {
    if (!Array.isArray(nf) || !nf.length || nf.length > MAX_UNFOLLOW || !nf.every(isPeerId)) {
        return null;
    }
    return Array.from(new Set(nf));
};

/**
 * A message to one person ("message1", 0.2.6), or null: to whom (to), the text (x: trimmed, 1 to MAX_MESSAGE
 * characters, control characters dropped) and a counter (n). It is sent to that person only.
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildMessage = (message) => {
    if (!isObject(message) || message.t !== 'm' || !isPeerId(message.to) || typeof message.x !== 'string'
            || !intWithin(message.n, 0, 2147483647)) {
        return null;
    }
    // eslint-disable-next-line no-control-regex
    const text = message.x.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
    if (!text || Array.from(text).length > MAX_MESSAGE) {
        return null;
    }
    return {t: 'm', to: message.to, x: text, n: message.n};
};

/** What a one-to-one talk's message does ("onetoone1"). */
export const TALK_ACTIONS = Object.freeze(['invite', 'accept', 'decline', 'end']);

/**
 * A one-to-one talk's message ("onetoone1", 0.2.6), or null: an invitation to talk one to one, its answer, or the
 * end (do), to whom (to) and a counter (n). It is sent to that person only. While a talk lasts, each of the two names
 * the other in their own state (ot); a talk is only where the two name each other.
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildTalk = (message) => (isObject(message) && message.t === 'o' && TALK_ACTIONS.indexOf(message.do) !== -1
    && isPeerId(message.to) && intWithin(message.n, 0, 2147483647) ? {t: 'o', 'do': message.do, to: message.to, n: message.n}
    : null);

/** Most house rules one let-through names (a room has at most scene_validator::MAX_HOUSERULES). */
export const MAX_RULES = 8;

/**
 * A let-through ("rule1", 0.2.8), or null: a student at a house rule's role-play place clears those rules (r) for one
 * person (to), with a counter (n).
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildLetThrough = (message) => {
    if (!isObject(message) || message.t !== 'r' || message.do !== 'clear' || !isPeerId(message.to)
            || !intWithin(message.n, 0, 2147483647) || !Array.isArray(message.r) || !message.r.length
            || message.r.length > MAX_RULES || !message.r.every(isItemId)) {
        return null;
    }
    return {t: 'r', 'do': 'clear', to: message.to, r: message.r.slice(), n: message.n};
};

/**
 * A teacher's action on the room ("moderate1", 0.2.6), or null: what (do: a MODERATE_ACTIONS key), to whom (to: for
 * mute, unmute and remove only), where (sc and at: for bring, the teacher's room and place; sc for follow) and a
 * counter (n). Receivers act on it only from someone the server lists as a moderator.
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildModerate = (message) => {
    if (!isObject(message) || message.t !== 'x' || !Object.prototype.hasOwnProperty.call(MODERATE_ACTIONS, message.do)
            || !intWithin(message.n, 0, 2147483647)) {
        return null;
    }
    const named = MODERATE_ACTIONS[message.do];
    if (named !== isPeerId(message.to) || (!named && message.to !== undefined)) {
        return null;
    }
    const built = {t: 'x', 'do': message.do, n: message.n};
    if (named) {
        built.to = message.to;
    }
    if (message.do === 'bring' || message.do === 'follow') {
        if (!isSceneId(message.sc)) {
            return null;
        }
        built.sc = message.sc;
    }
    if (message.do === 'bring') {
        const at = vectorWithin(message.at, LIMITS.maxcoord);
        if (!at) {
            return null;
        }
        built.at = at;
    }
    return built;
};

/**
 * Check the exhibit records of a state ("exhibit1"): keep the valid ones, rounded.
 *
 * @param {*} list The state's ex.
 * @returns {Object[]|null}
 */
const buildExhibits = (list) => {
    if (!Array.isArray(list)) {
        return null;
    }
    const kept = list.slice(0, MAX_EXHIBITS).map(exhibitRecord).filter((r) => r !== null);
    return kept.length ? kept : null;
};

/**
 * Whether a value is an integer within bounds.
 *
 * @param {*} v The value.
 * @param {number} lo Lowest.
 * @param {number} hi Highest.
 * @returns {boolean}
 */
const intWithin = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/**
 * One exhibit record rebuilt from its known keys, rounded, or null when it is not valid.
 *
 * @param {*} r The record.
 * @returns {Object|null}
 */
const exhibitRecord = (r) => {
    if (!isObject(r) || typeof r.i !== 'string' || !EXHIBIT_ID.test(r.i) || !intWithin(r.n, 0, 2147483647)
            || !exhibitClockOk(r.t)) {
        return null;
    }
    const [phase, rate, t0] = r.t;
    if (!intWithin(r.l, 0, 255) || !intWithin(r.h, -1, MAX_PART) || !intWithin(r.m, -1, MAX_MARKER) || !exhibitLookOk(r)) {
        return null;
    }
    const round3 = (v) => Math.round(v * 1000) / 1000;
    const record = {i: r.i, n: r.n, t: [round3(phase), round3(rate), t0], l: r.l, h: r.h, m: r.m};
    if (r.p !== undefined && r.p !== null) {
        record.p = round3(r.p);
    }
    if (r.a !== undefined && r.a > 0) {
        record.a = round3(r.a);
    }
    if (r.x !== undefined && r.x > 0) {
        record.x = r.x;
    }
    // A simulation's start, accumulators and parameter values (slice 7): at most MAX_SIM numbers, each finite.
    if (r.v !== undefined) {
        if (!exhibitSimOk(r.v)) {
            return null;
        }
        // A millionth, as the sender rounds them (exhibit.js SIM_ROUND): the orrery's days hold the second.
        record.v = r.v.map((n) => Math.round(n * 1e6) / 1e6);
    }
    return record;
};

/**
 * Whether an exhibit record's simulation values (v) are valid: 1 to MAX_SIM finite numbers within 1e9.
 *
 * @param {*} v
 * @returns {boolean}
 */
const exhibitSimOk = (v) => Array.isArray(v) && v.length >= 1 && v.length <= MAX_SIM
    && v.every((n) => isNumber(n) && Math.abs(n) <= 1e9);

/**
 * Whether an exhibit record's clock [phase, rate, t0] is valid.
 *
 * @param {*} t The clock.
 * @returns {boolean}
 */
const exhibitClockOk = (t) => Array.isArray(t) && t.length === 3 && t.every(isNumber) && t[0] >= 0 && t[0] <= 3600
    && Math.abs(t[1]) <= 16 && intWithin(t[2], 0, 1e13);

/**
 * Whether a record's cutaway, explode and x-ray (slice 3, each optional) are valid.
 *
 * @param {Object} r The record.
 * @returns {boolean}
 */
const exhibitLookOk = (r) => (r.p === undefined || r.p === null || (isNumber(r.p) && Math.abs(r.p) <= 40))
    && (r.a === undefined || (isNumber(r.a) && r.a >= 0 && r.a <= 1))
    && (r.x === undefined || intWithin(r.x, 0, 255));

/**
 * A world message's body record [k, x, y, z, qx, qy, qz, qw, sl], rounded, or null.
 *
 * @param {*} b
 * @returns {Array|null}
 */
const worldBody = (b) => {
    if (!Array.isArray(b) || b.length !== 9 || typeof b[0] !== 'string' || !BODY_KEY.test(b[0])) {
        return null;
    }
    const pose = vectorOk(b.slice(1, 8));
    if (!pose || (b[8] !== 0 && b[8] !== 1)) {
        return null;
    }
    return [b[0]].concat(pose, [b[8]]);
};

/**
 * A position and a rotation [x, y, z, qx, qy, qz, qw] within bounds, rounded and normalised, or null.
 *
 * @param {*} v
 * @returns {number[]|null}
 */
const vectorOk = (v) => {
    if (!Array.isArray(v) || v.length !== 7 || !v.every(isNumber)) {
        return null;
    }
    if (v.slice(0, 3).some((c) => Math.abs(c) > LIMITS.maxcoord) || v.slice(3).some((c) => Math.abs(c) > MAX_QUAT)) {
        return null;
    }
    const q = normaliseQuat(v.slice(3));
    if (!q) {
        return null;
    }
    return v.slice(0, 3).map((c) => round(c, 1000)).concat(q.map((c) => round(c, 10000)));
};

/**
 * A world intent, rebuilt, or null.
 *
 * @param {*} i
 * @returns {Array|null}
 */
const worldIntent = (i) => { // eslint-disable-line complexity
    if (!Array.isArray(i) || typeof i[0] !== 'string') {
        return null;
    }
    const verb = i[0];
    if (verb === 'reset') {
        return i.length === 1 ? ['reset'] : null;
    }
    if (verb === 'set') {
        const value = worldValue(i[2]);
        return i.length === 3 && typeof i[1] === 'string' && WORLD_KEY.test(i[1]) && value !== null
            ? ['set', i[1], value] : null;
    }
    if (typeof i[1] !== 'string' || !BODY_KEY.test(i[1])) {
        return null;
    }
    const k = i[1];
    if ((verb === 'grab' || verb === 'pour') && i.length === 2) {
        return [verb, k];
    }
    if (verb === 'talk' && i.length === 3 && (i[2] === 0 || i[2] === 1)) {
        return [verb, k, i[2]];
    }
    if (verb === 'drop' && i.length === 5 && i.slice(2).every((c) => isNumber(c) && Math.abs(c) <= 50)) {
        return [verb, k].concat(i.slice(2).map((c) => round(c, 100)));
    }
    if ((verb === 'hold' || verb === 'put') && i.length === 9) {
        const pose = vectorOk(i.slice(2));
        return pose ? [verb, k].concat(pose) : null;
    }
    return null;
};

/**
 * A shared state value: true, false, an integer |v| <= 1e9 or text of at most 64 characters; else null.
 *
 * @param {*} v
 * @returns {boolean|number|string|null}
 */
const worldValue = (v) => {
    if (typeof v === 'boolean' || (Number.isInteger(v) && Math.abs(v) <= 1e9)) {
        return v;
    }
    return typeof v === 'string' && v.length <= 64 ? v : null;
};

/**
 * A list of a world message, each entry rebuilt by a function; null when none is left.
 *
 * @param {*} list
 * @param {Function} check
 * @returns {Array|null}
 */
const worldList = (list, check) => {
    if (!Array.isArray(list)) {
        return null;
    }
    const kept = list.slice(0, MAX_WORLD_LIST).map(check).filter((e) => e !== null);
    return kept.length ? kept : null;
};

/**
 * A world message's shared state, or null.
 *
 * @param {*} s
 * @returns {Object|null}
 */
const worldState = (s) => {
    if (!isObject(s)) {
        return null;
    }
    const out = {};
    Object.keys(s).slice(0, MAX_WORLD_STATE).forEach((key) => {
        const value = WORLD_KEY.test(key) ? worldValue(s[key]) : null;
        if (value !== null) {
            out[key] = value;
        }
    });
    return Object.keys(out).length ? out : null;
};

/**
 * Rebuild a world message ("world1") from its known keys, or null.
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildWorld = (message) => {
    if (!isObject(message) || message.t !== 'w' || !isSceneId(message.sc) || !intWithin(message.n, 0, MAX_SEQ)) {
        return null;
    }
    const built = {t: 'w', sc: message.sc, n: message.n};
    if (message.f === 1) {
        built.f = 1;
    }
    if (message.aw === 1) {
        built.aw = 1;
    }
    const pt = message.pt;
    if (Array.isArray(pt) && pt.length === 2 && intWithin(pt[1], 1, MAX_WORLD_PARTS) && intWithin(pt[0], 0, pt[1] - 1)) {
        built.pt = [pt[0], pt[1]];
    }
    const holdOk = (h) => (Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && BODY_KEY.test(h[0])
        && typeof h[1] === 'string' && PEER_ID.test(h[1]) ? [h[0], h[1]] : null);
    const characterOk = (c) => (Array.isArray(c) && c.length === 4 && typeof c[0] === 'string' && BODY_KEY.test(c[0])
        && intWithin(c[1], -180, 180) && typeof c[2] === 'string' && (c[2] === '' || PEER_ID.test(c[2]))
        && typeof c[3] === 'string' && (c[3] === '' || GESTURE_WORD.test(c[3])) ? [c[0], c[1], c[2], c[3]] : null);
    const optional = {b: worldList(message.b, worldBody), s: worldState(message.s), c: worldList(message.c, characterOk),
        i: worldList(message.i, worldIntent)};
    Object.keys(optional).forEach((key) => {
        if (optional[key]) {
            built[key] = optional[key];
        }
    });
    // Holds are the whole list: an empty list says nobody holds anything.
    if (Array.isArray(message.h)) {
        built.h = message.h.slice(0, MAX_WORLD_LIST).map(holdOk).filter((h) => h !== null);
    }
    return built;
};

/**
 * Encode a message for a channel.
 *
 * @param {string} channel 'pose' or 'state'.
 * @param {Object} message The message (see the module description).
 * @returns {string|null} JSON, or null when the message breaks the rules or is too large.
 */
export const encode = (channel, message) => {
    let built = null;
    if (channel === 'pose') {
        built = buildPose(message);
        if (built) {
            built.h = roundPose(built.h);
            built.l = roundPose(built.l);
            built.r = roundPose(built.r);
        }
    } else if (channel === 'state') {
        built = buildStateChannel(message);
    }
    if (!built) {
        return null;
    }
    let text = JSON.stringify(built);
    // A state too large with several exhibits drops the oldest exhibit records (listed oldest first) until it fits,
    // rather than losing the whole state (the hand, the slide, the dance).
    // A pose too large with many actors drops actors from the end (the characters after the creatures) until it fits.
    if (channel === 'pose' && Array.isArray(built.a)) {
        while (byteLength(text) > LIMITS.pose && built.a.length > 1) {
            built.a.pop();
            text = JSON.stringify(built);
        }
    }
    if (channel === 'state' && Array.isArray(built.ex)) {
        while (byteLength(text) > LIMITS.state && built.ex.length > 1) {
            built.ex.shift();
            text = JSON.stringify(built);
        }
    }
    // Still too large (every id at its longest): the poke goes ("poke1", passing), then the last exhibit record, rather
    // than the whole state.
    ['pk', 'ex'].forEach((key) => {
        if (channel === 'state' && built[key] && byteLength(text) > LIMITS.state) {
            delete built[key];
            text = JSON.stringify(built);
        }
    });
    const limit = {w: LIMITS.world, m: LIMITS.message}[built.t] || LIMITS[channel];
    return byteLength(text) <= limit ? text : null;
};

/**
 * Decode a message received on a channel.
 *
 * @param {string} channel 'pose' or 'state'.
 * @param {*} data The received data (a string).
 * @returns {Object|null} The rebuilt message (quaternions normalised), or null when invalid or
 *     too large.
 */
export const decode = (channel, data) => {
    if (channel !== 'pose' && channel !== 'state') {
        return null;
    }
    // A world message ("world1") on the state channel may be longer than a state.
    const most = channel === 'state' ? LIMITS.world : LIMITS[channel];
    if (typeof data !== 'string' || data.length > most || byteLength(data) > most) {
        return null;
    }
    let parsed;
    try {
        parsed = JSON.parse(data);
    } catch (e) {
        return null;
    }
    if (channel === 'pose') {
        return buildPose(parsed);
    }
    if (isObject(parsed) && ['w', 'm', 'x', 'o', 'r'].includes(parsed.t)) {
        return byteLength(data) <= (parsed.t === 'm' ? LIMITS.message : LIMITS.world) ? buildStateChannel(parsed) : null;
    }
    return byteLength(data) <= LIMITS.state ? buildState(parsed) : null;
};

/**
 * Rebuild a message of the state channel by its type: a state (s), a world (w, "world1"), a message to one person (m,
 * "message1"), a teacher's action (x, "moderate1"), a one-to-one talk's message (o, "onetoone1") or a let-through (r,
 * "rule1").
 *
 * @param {*} message
 * @returns {Object|null}
 */
const buildStateChannel = (message) => {
    const type = isObject(message) ? message.t : null;
    if (type === 'w') {
        return buildWorld(message);
    }
    if (type === 'm') {
        return buildMessage(message);
    }
    if (type === 'x') {
        return buildModerate(message);
    }
    if (type === 'o') {
        return buildTalk(message);
    }
    if (type === 'r') {
        return buildLetThrough(message);
    }
    return buildState(message);
};
