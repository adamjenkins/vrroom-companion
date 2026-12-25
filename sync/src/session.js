// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: one client WebSocket — hello, token checks, rate limits, frame handling (incl. sculpting
// ops and replays), deadlines.

import {decode, encode} from './codec.js';
import {presenceReceipt, verify, MAX_LIFETIME} from './jwt.js';
import * as Protocol from './protocol.js';
import {createAbuseCounter, createSessionLimits} from './ratelimit.js';
import {checkOp} from './sculptcodec.js';

const {CLOSE} = Protocol;

/** WebSocket readyState OPEN. */
const OPEN = 1;

/** Time a client has to send hello, in ms. */
export const HELLO_TIMEOUT_MS = 5000;

/** Grace after token expiry before a joined session is closed (4410), in seconds. */
export const EXPIRY_GRACE = 30;

/** Malformed frames in a row that close the session (4000). */
export const MAX_MALFORMED = 20;

/** Missed WebSocket pongs that end the connection. */
export const MAX_MISSED_PONGS = 2;

/** A peer of kind 'attempt' gets a presence receipt (present1) this often while connected, in ms. */
export const PRESENT_EVERY_MS = 30000;

/** Its first receipt comes this long after it joined, in ms (the deadline sweep runs every second, so within ~2 s). */
export const PRESENT_FIRST_MS = 1000;

/**
 * One client connection.
 */
export class Session {
    /**
     * @param {Object} ws A ws WebSocket (or a test double with the same surface).
     * @param {Object} context
     * @param {Object} context.config Configuration (src/config.js).
     * @param {Object} context.rooms Rooms (src/rooms.js).
     * @param {Object} context.log Logger.
     * @param {function(): number} context.now Clock in ms.
     * @param {Object} [context.refusals] Refusal log (src/diagnostics.js).
     * @param {function(Session, number): void} [context.onDone] Called once when the socket closed.
     */
    constructor(ws, {config, rooms, log, now, refusals = null, onDone = null}) {
        this.ws = ws;
        this.refusals = refusals;
        this.config = config;
        this.rooms = rooms;
        this.log = log;
        this.now = now;
        this.onDone = onDone;
        const start = now();
        /** 'pending' → 'joined' → 'closed' */
        this.phase = 'pending';
        this.helloDeadline = start + HELLO_TIMEOUT_MS;
        this.limits = createSessionLimits(start);
        this.abuse = createAbuseCounter();
        this.malformed = 0;
        this.room = null;
        this.peer = null;
        this.iss = '';
        this.sub = '';
        this.roomid = '';
        this.exp = 0;
        this.seen = null;
        this.lastPoke = null;
        /** Whether this session's join token asked for presence receipts (present1, opt-in per session). */
        this.receipts = false;
        /** Whether this session's join token asked for let-throughs (rule1, opt-in per session). */
        this.rules = false;
        /** When the next presence receipt is due (ms), set when the session joins. */
        this.presentDue = 0;
        this.awaitingPong = false;
        this.missedPongs = 0;
        this.done = false;

        ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
        ws.on('close', (code) => this.onSocketClose(code));
        ws.on('error', () => {
            // ws closes the socket itself (e.g. 1009 for an oversize frame); 'close' follows.
        });
        ws.on('pong', () => {
            this.awaitingPong = false;
            this.missedPongs = 0;
        });
    }

    /**
     * Buffered outgoing bytes.
     *
     * @returns {number}
     */
    get bufferedAmount() {
        return Number(this.ws.bufferedAmount) || 0;
    }

    /**
     * Whether this session is the live session of its peer.
     *
     * @returns {boolean}
     */
    get joined() {
        return this.phase === 'joined' && this.peer !== null && this.peer.session === this;
    }

    /**
     * Send a frame when the socket is open.
     *
     * @param {string} frame
     */
    send(frame) {
        if (this.ws.readyState === OPEN) {
            this.ws.send(frame);
        }
    }

    /**
     * Report a refusal or a protocol close to the log (rate-limited there).
     *
     * @param {string} event
     * @param {string} reason
     */
    refused(event, reason) {
        if (this.refusals) {
            this.refusals.report(event, reason);
        }
    }

    /**
     * Rooms calls this when the session has been admitted.
     *
     * @param {Object} room
     * @param {Object} peer
     */
    attach(room, peer) {
        this.room = room;
        this.peer = peer;
        this.phase = 'joined';
        this.seen = new Map();
        this.presentDue = this.now() + PRESENT_FIRST_MS;
    }

    /**
     * Close the socket without further room handling (Rooms has done it, or there is nothing to do).
     *
     * @param {number} code
     * @param {string} [reason] Close reason text (a short word, never personal data).
     */
    kick(code, reason = '') {
        this.phase = 'closed';
        this.closeSocket(code, reason);
    }

    /**
     * Cut a connection that has not said hello, to make room for a newer one. No closing handshake: the socket is free at
     * once.
     */
    drop() {
        this.phase = 'closed';
        this.ws.terminate();
    }

    /**
     * Remove the peer from its room (when this is its live session), then close.
     *
     * @param {number} code Close code.
     * @param {string} reason Leave reason for the others.
     * @param {string} [closereason] Close reason text.
     */
    end(code, reason, closereason = '') {
        if (this.joined) {
            this.rooms.remove(this.room, this.peer, reason);
        }
        this.kick(code, closereason);
    }

    /**
     * Remove the peer (reason 'removed') and close — slow consumer, rate limit, protocol violation.
     *
     * @param {number} code
     * @param {string} [closereason] Close reason text.
     */
    fail(code, closereason = '') {
        this.end(code, 'removed', closereason);
    }

    /**
     * Server shutdown: close with 1001 and keep the peer state as it is (the process ends).
     */
    shutdown() {
        this.kick(CLOSE.GOING_AWAY);
    }

    /**
     * Close the socket if it is still open.
     *
     * @param {number} code
     * @param {string} [reason]
     */
    closeSocket(code, reason = '') {
        try {
            if (this.ws.readyState === OPEN || this.ws.readyState === 0) {
                if (reason) {
                    this.ws.close(code, reason);
                } else {
                    this.ws.close(code);
                }
            }
        } catch (e) {
            this.ws.terminate();
        }
    }

    /**
     * The socket closed (for whatever reason).
     *
     * @param {number} code
     */
    onSocketClose(code) {
        if (this.done) {
            return;
        }
        this.done = true;
        if (this.joined) {
            // Unexpected close: away for the grace period, the others are told later if needed.
            this.rooms.away(this.room, this.peer, this.now());
        }
        this.phase = 'closed';
        if (this.onDone) {
            this.onDone(this, code);
        }
    }

    /**
     * Count a malformed frame; too many in a row close the session.
     */
    onMalformed() {
        this.malformed += 1;
        if (this.malformed >= MAX_MALFORMED) {
            // Usually a browser whose codec differs from this server's: say so in the log, so that an
            // administrator sees why a room keeps dropping people.
            this.refused('session_protocol', 'malformed');
            this.send(Protocol.error('protocol'));
            this.fail(CLOSE.PROTOCOL, 'protocol');
        }
    }

    /**
     * A frame arrived.
     *
     * @param {Buffer} data
     * @param {boolean} isBinary
     */
    onMessage(data, isBinary) {
        if (this.phase === 'closed') {
            return;
        }
        const now = this.now();
        const frame = Protocol.parseClient(data, isBinary);
        // Op frames of a joined session have their own bucket (60/s, burst 120); everything else,
        // and anything before hello, takes from the all-frames bucket.
        const isOp = this.phase === 'joined' && frame !== null && frame !== Protocol.UNKNOWN && frame.t === 'op';
        if (!(isOp ? this.limits.op : this.limits.all).take(now)) {
            if (this.abuse.add(now)) {
                this.send(Protocol.error('ratelimited'));
                this.fail(CLOSE.RATE);
            } else if (isOp) {
                // The op was not sequenced: the client keeps it pending and sends it again later.
                this.send(Protocol.error('ratelimited'));
            }
            return;
        }
        if (this.phase === 'pending') {
            if (frame === null || frame === Protocol.UNKNOWN || frame.t !== 'hello') {
                this.refused('join_refused', 'protocol');
                this.send(Protocol.error('protocol'));
                this.kick(CLOSE.PROTOCOL, 'protocol');
                return;
            }
            this.onHello(frame.token, now);
            return;
        }
        if (frame === Protocol.UNKNOWN) {
            return;
        }
        if (frame === null) {
            this.onMalformed();
            return;
        }
        switch (frame.t) {
            case 'auth':
                this.malformed = 0;
                if (this.limits.auth.take(now)) {
                    this.onAuth(frame.token, now);
                }
                return;
            case 'pose':
                if (!this.limits.pose.take(now)) {
                    return;
                }
                this.onPose(frame.d, now);
                return;
            case 'state':
                // The bucket (state or world) depends on the decoded message: onState takes from it.
                this.onState(frame.d, frame.to, now);
                return;
            case 'ping':
                this.malformed = 0;
                if (this.limits.ping.take(now)) {
                    this.send(Protocol.pong(frame.n));
                }
                return;
            case 'leave':
                this.malformed = 0;
                this.end(CLOSE.NORMAL, 'left');
                return;
            case 'op':
                this.onOp(frame.d);
                return;
            case 'replay':
                this.malformed = 0;
                if (!this.limits.replay.take(now)) {
                    this.send(Protocol.error('ratelimited'));
                    return;
                }
                this.onReplay(frame.from);
                return;
            default:
                // A second hello: protocol misuse.
                this.onMalformed();
        }
    }

    /**
     * hello: verify the token and ask the rooms to admit this session.
     *
     * @param {string} token
     * @param {number} now ms
     */
    onHello(token, now) {
        const result = verify(token, this.config.secret, {
            purpose: 'join',
            issuers: this.config.issuers,
            now: Math.floor(now / 1000),
            maxLifetime: MAX_LIFETIME.join,
        });
        if (!result.ok) {
            this.refused('join_refused', result.why);
            this.kick(result.code);
            return;
        }
        const claims = result.claims;
        this.iss = claims.iss;
        this.sub = claims.sub;
        this.roomid = claims.room;
        this.exp = claims.exp;
        // Set before admitting: the welcome Rooms sends announces present1 only to a session that asked for it.
        this.receipts = claims.receipts === true;
        this.rules = claims.rules === true;
        const admitted = this.rooms.admit(this, claims, now);
        if (!admitted.ok) {
            if (admitted.code === CLOSE.REMOVED) {
                // Removed by a teacher from this room, which has not emptied since: the close code says it all.
                this.refused('join_refused', 'removed');
                this.kick(CLOSE.REMOVED, 'removed');
                return;
            }
            this.refused('join_refused', admitted.code === CLOSE.FULL ? 'full' : 'busy');
            this.send(Protocol.error(admitted.code === CLOSE.FULL ? 'full' : 'busy'));
            this.kick(admitted.code);
        }
    }

    /**
     * auth: a fresh token for the same peer and room extends the session and replaces the peer's rights.
     *
     * @param {string} token
     * @param {number} now ms
     */
    onAuth(token, now) {
        if (!this.joined) {
            return;
        }
        const seconds = Math.floor(now / 1000);
        const result = verify(token, this.config.secret, {
            purpose: 'join',
            issuers: this.config.issuers,
            now: seconds,
            maxLifetime: MAX_LIFETIME.join,
        });
        if (!result.ok || result.claims.iss !== this.iss || result.claims.sub !== this.sub ||
                result.claims.room !== this.roomid || result.claims.exp <= seconds) {
            this.send(Protocol.error('auth'));
            return;
        }
        this.exp = Math.max(this.exp, result.claims.exp);
        // Moodle checked this person's rights again when it signed this token: they hold from now on.
        this.rooms.renew(this.room, this.peer, result.claims);
        this.send(Protocol.authok(this.exp));
    }

    /**
     * pose: validate with the Phase 3 codec, store the re-encoded string for the next tick.
     *
     * @param {string} data
     * @param {number} now ms
     */
    onPose(data, now) {
        if (!this.joined) {
            return;
        }
        const message = decode('pose', data);
        const clean = message ? encode('pose', message) : null;
        if (clean === null) {
            this.onMalformed();
            return;
        }
        this.malformed = 0;
        this.rooms.setPose(this.peer, clean, now);
    }

    /**
     * state: validate, take from the state bucket (4/s) or, for a world message ("world1", t 'w'), from the world
     * bucket (30/s); then relay to one peer (not stored), a world message to everyone else (not stored), or a plain
     * state to everyone else (stored for late joiners). A frame over its bucket is dropped silently.
     *
     * @param {string} data
     * @param {string|undefined} to
     * @param {number} now ms
     */
    onState(data, to, now) {
        if (!this.joined) {
            return;
        }
        const message = decode('state', data);
        let clean = message ? encode('state', message) : null;
        if (clean === null) {
            this.onMalformed();
            return;
        }
        const world = message.t === 'w';
        // Addressed messages (message1) and teacher actions (moderate1) have their own buckets too.
        const bucket = world ? this.limits.world : message.t === 'm' ? this.limits.message :
            message.t === 'x' ? this.limits.moderate : message.t === 'o' ? this.limits.onetoone : this.limits.state;
        if (!bucket.take(now)) {
            return;
        }
        if (message.t === 'm' || message.t === 'o') {
            // A message (message1) or a one-to-one talk request (onetoone1): only ever to the one person it names, in
            // the sender's room; never stored, never broadcast. One-to-one talk needs the activity's setting.
            this.malformed = 0;
            if (to && message.to === to && (message.t === 'm' || this.peer.onetoone !== false)) {
                this.rooms.sendStateTo(this.room, this.peer, to, clean);
            }
            return;
        }
        if (message.t === 'r') {
            // A let-through (rule1): only from a session that asked for rule1, only to the one person it names, in the
            // sender's room; never stored, never broadcast.
            this.malformed = 0;
            if (this.rules && to && message.to === to) {
                this.rooms.sendStateTo(this.room, this.peer, to, clean);
            }
            return;
        }
        if (message.t === 'x') {
            // To everyone else in the room, and only from someone who may moderate (Rooms.moderate decides).
            this.malformed = 0;
            if (!to) {
                this.rooms.moderate(this.room, this.peer, message, clean);
            }
            return;
        }
        // With one-to-one talk off in the activity, the talk partner (ot, onetoone1) is left out of the state.
        if (!world && this.peer.onetoone === false && Object.hasOwn(message, 'ot')) {
            delete message.ot;
            clean = encode('state', message);
            if (clean === null) {
                return;
            }
        }
        // A new poke (poke1) also takes from the poke bucket; the counter of the last one relayed tells new from old.
        const poke = !world && message.pk ? message.pk.n : null;
        if (poke !== null && poke !== this.lastPoke && !this.limits.poke.take(now)) {
            return;
        }
        if (poke !== null) {
            this.lastPoke = poke;
        }
        this.malformed = 0;
        if (to) {
            this.rooms.sendStateTo(this.room, this.peer, to, clean);
        } else if (world) {
            this.rooms.relayWorld(this.room, this.peer, clean);
        } else {
            this.rooms.setState(this.room, this.peer, clean);
        }
    }

    /**
     * op: check the shape, then let the room sequence it and send it to everyone (the sender too).
     *
     * @param {string} data
     */
    onOp(data) {
        if (!this.joined) {
            return;
        }
        const clean = checkOp(data);
        if (clean === null) {
            this.onMalformed();
            return;
        }
        this.malformed = 0;
        this.rooms.appendOp(this.room, this.peer, clean);
    }

    /**
     * replay: send the ops after `from` (or a gap), then live ops.
     *
     * @param {number} from
     */
    onReplay(from) {
        if (!this.joined) {
            return;
        }
        this.rooms.requestReplay(this.room, this.peer, from);
    }

    /**
     * Deadlines, checked by the server's sweep (every second): hello timeout, session expiry and the next presence
     * receipt (present1).
     *
     * @param {number} now ms
     */
    checkDeadlines(now) {
        if (this.phase === 'pending' && now >= this.helloDeadline) {
            this.kick(CLOSE.HELLO_TIMEOUT);
            return;
        }
        if (this.joined && now >= (this.exp + EXPIRY_GRACE) * 1000) {
            this.end(CLOSE.EXPIRED, 'expired');
            return;
        }
        this.sendPresence(now);
    }

    /**
     * present1: when due, send this peer alone a presence receipt for the room the server really holds it in. Only a
     * live session whose join token asked for receipts (receipts: true; its welcome listed present1) of a peer of kind
     * 'attempt' gets one (a teacher's preview none), and only while its join token is valid (not in the grace after
     * expiry). A session that has left, closed or been replaced is not joined, so the
     * receipts stop with it; nothing is logged.
     *
     * @param {number} now ms
     */
    sendPresence(now) {
        if (!this.receipts || !this.joined || this.peer.kind !== 'attempt' || now < this.presentDue ||
                Math.floor(now / 1000) >= this.exp) {
            return;
        }
        this.presentDue = now + PRESENT_EVERY_MS;
        const receipt = presenceReceipt({iss: this.room.iss, sub: this.peer.sub, room: this.room.room,
            now: Math.floor(now / 1000)}, this.config.secret);
        this.send(Protocol.present(receipt));
    }

    /**
     * WebSocket ping, every server ping interval; missing pongs end the connection.
     */
    heartbeat() {
        if (this.phase === 'closed' || this.ws.readyState !== OPEN) {
            return;
        }
        if (this.awaitingPong) {
            this.missedPongs += 1;
            if (this.missedPongs >= MAX_MISSED_PONGS) {
                // Counts as an unexpected close: the peer is away for the grace period.
                this.ws.terminate();
                return;
            }
        }
        this.awaitingPong = true;
        try {
            this.ws.ping();
        } catch (e) {
            this.ws.terminate();
        }
    }
}
