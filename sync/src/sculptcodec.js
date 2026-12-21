// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: shape check of collaborative sculpting operations (mod_vrmakerspace op payloads).

/**
 * An op is a JSON object (mod_vrmakerspace build contract §3) with these keys, in this order:
 * k kind, a author, s stroke id, i op index, p position [x, y, z], r radius, st strength,
 * d displacement [dx, dy, dz], x axis [x, y, z], g angle, t target stroke id, m mirror flag (1),
 * sh shape name, tx text, md selection mode, sm selection or merge verb, ids element ids, e edge
 * [v1, v2], n count or segments, sc scale [sx, sy, sz]. Kinds starting with m work on the polygon mesh.
 *
 * The server checks the shape only (types, integer ranges, vector lengths, the kind); the value
 * ranges are the clients' business, which apply every op through the same deterministic checks.
 * The op is rebuilt from known keys only, in the contract order, without `a`: the author of a
 * relayed op is the peer id of the sender, set by the server, never what a browser claims.
 */

/** Op kinds. */
export const OP_KINDS = Object.freeze(['add', 'carve', 'smooth', 'grab', 'twist', 'inflate', 'pinch', 'flatten',
    'shape', 'cutshape', 'end', 'undo', 'redo', 'lock', 'unlock', 'save', 'hz', 'msel', 'mprim', 'mxf', 'mext', 'minset',
    'mbevel', 'mloop', 'mmerge', 'mdel', 'mfill', 'mflip', 'mmirror', 'mbake', 'qadd', 'qbond', 'qdel', 'qfill']);

/** Largest op string (the `d` of an op frame), in characters. */
export const MAX_OP_DATA = 1024;

/** Largest stroke id, op index and target stroke id. */
const MAX_INT = 2147483647;

/** Largest author string a client may include (it is dropped). */
const MAX_AUTHOR = 40;

/** Integer keys (1..MAX_INT). */
const INT_KEYS = Object.freeze(['s', 'i', 't', 'm', 'n']);

/** String keys, and their longest length (printable ASCII only). */
const STRING_KEYS = Object.freeze(['sh', 'tx', 'md', 'sm']);
const MAX_STRING = 40;

/** Three-component vector keys. */
const VECTOR_KEYS = Object.freeze(['p', 'd', 'x', 'sc']);

/** Plain number keys. */
const NUMBER_KEYS = Object.freeze(['r', 'st', 'g']);

/** Keys kept in a relayed op, in contract order (`a` is left out on purpose). */
const ORDER = Object.freeze(['k', 's', 'i', 'p', 'r', 'st', 'd', 'x', 'g', 't', 'm', 'sh', 'tx', 'md', 'sm', 'ids', 'e',
    'n', 'sc']);

/**
 * Whether a value is a finite number.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Whether a value is an integer in 1..MAX_INT.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isId = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_INT;

/**
 * Whether a value is an array of three finite numbers.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isVector = (value) => Array.isArray(value) && value.length === 3 && value.every(isNumber);

/**
 * Whether a value is an array of safe non-negative integers (mesh element ids reach 2^53 - 1, so
 * they are not ids in the isId sense). Its length is bounded by the size of the op.
 *
 * @param {*} value
 * @returns {boolean}
 */
const isIdList = (value) => Array.isArray(value) && value.every((id) => Number.isSafeInteger(id) && id >= 0);

/**
 * Whether a value is one of the op kinds.
 *
 * @param {*} value
 * @returns {boolean}
 */
export const isOpKind = (value) => typeof value === 'string' && OP_KINDS.includes(value);

/**
 * Check the shape of an op string and rebuild it from known keys.
 *
 * @param {*} data The `d` of an op frame.
 * @returns {string|null} The op as a fresh JSON string (known keys only, contract order, no `a`,
 *     ASCII only), or null when it is not a string of at most MAX_OP_DATA characters holding a JSON
 *     object with a known kind and well-typed fields.
 */
export const checkOp = (data) => {
    if (typeof data !== 'string' || data.length < 2 || data.length > MAX_OP_DATA) {
        return null;
    }
    let value;
    try {
        value = JSON.parse(data);
    } catch (e) {
        return null;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !isOpKind(value.k)) {
        return null;
    }
    if (Object.hasOwn(value, 'a') && (typeof value.a !== 'string' || value.a.length > MAX_AUTHOR)) {
        return null;
    }
    const clean = {};
    for (const key of ORDER) {
        if (!Object.hasOwn(value, key)) {
            continue;
        }
        const field = value[key];
        if (key === 'k') {
            clean.k = field;
        } else if (INT_KEYS.includes(key)) {
            if (!isId(field)) {
                return null;
            }
            clean[key] = field;
        } else if (VECTOR_KEYS.includes(key)) {
            if (!isVector(field)) {
                return null;
            }
            clean[key] = [field[0], field[1], field[2]];
        } else if (NUMBER_KEYS.includes(key)) {
            if (!isNumber(field)) {
                return null;
            }
            clean[key] = field;
        } else if (STRING_KEYS.includes(key)) {
            if (typeof field !== 'string' || field.length > MAX_STRING || !/^[\x20-\x7e]*$/.test(field)) {
                return null;
            }
            clean[key] = field;
        } else if (key === 'ids' || key === 'e') {
            if (!isIdList(field) || (key === 'e' && field.length !== 2)) {
                return null;
            }
            clean[key] = field.slice();
        }
    }
    const text = JSON.stringify(clean);
    return text.length <= MAX_OP_DATA ? text : null;
};
