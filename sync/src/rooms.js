// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright 2026 Adam Jenkins <adam@wisecat.net>
// vrroom-sync: rooms and peers, in memory only while used (capacity, replace, away grace, pose batching,
// the sequenced op ring of collaborative sculpting).

import {randomBytes} from 'node:crypto';
import * as Protocol from './protocol.js';

const {CLOSE} = Protocol;

/** A newcomer's first pose tick includes poses younger than this (ms). */
export const POSE_KEEP_MS = 3000;

/** Buffered bytes above which a session skips pose ticks. */
export const SKIP_BUFFERED = 262144;

/** Buffered bytes above which a session is closed as a slow consumer. */
export const MAX_BUFFERED = 4 * 1024 * 1024;

/** How often a teacher's mute is applied again to LiveKit while it lasts (ms): a fresh room token from Moodle would
 * otherwise let the muted person publish again. */
export const MUTE_REAPPLY_MS = 10000;

/** How often a teacher's removal is applied again to LiveKit while it lasts (ms). */
export const REMOVE_REAPPLY_MS = 10000;

/** How often the people in a room's voice channel are compared with the people in the room (ms; the sweep runs every
 * second, so about every 2 seconds). A room with someone muted or removed is compared at every sweep. */
export const VOICE_CHECK_MS = 1500;

/** After a start of the service nobody is removed from a voice channel for this long (ms): the browsers are still
 * reconnecting to the room, their voice connections went on meanwhile. */
export const VOICE_START_GRACE_MS = 30000;

/** Teacher actions (moderate1) that name a target person. */
const TARGETED = Object.freeze(['mute', 'unmute', 'remove']);

/** Most ops a room's ring keeps (the oldest are dropped). */
export const RING_MAX_OPS = 50000;

/** Most bytes of serialised entries a room's ring keeps (the oldest are dropped). */
export const RING_MAX_BYTES = 16 * 1024 * 1024;

/** Dropped ring slots after which the ring array is compacted. */
const RING_COMPACT = 4096;

/**
 * A new random room instance epoch: 16 lowercase hex characters.
 *
 * @returns {string}
 */
export const newEpoch = () => randomBytes(8).toString('hex');

/**
 * Session interface used by Rooms (src/session.js implements it; tests use fakes):
 * - send(frame: string): void — send if open;
 * - attach(room, peer): void — the session joined (Rooms calls it before sending welcome);
 * - kick(code: number): void — close the socket without any further room handling;
 * - fail(code: number): void — remove the peer (reason 'removed') and close;
 * - bufferedAmount: number;
 * - seen: Map<string, number> — pose sequence last sent per peer (set by attach).
 *
 * Sculpting ops (mod_vrmakerspace): every room instance has a random `epoch` and an op sequence number
 * `seq` (0 when the room is created; a room created after it emptied is a new instance). Each op gets
 * n = ++seq and is kept in the room's ring. A peer receives live ops only once it is `live`: after a
 * replay it asked for has completed (replayed frame). Before that, and while its replay runs, the ops
 * reach it through the replay, so every peer sees each op once and in sequence order. A replay is
 * sent in frames of at most MAX_REPLAY_FRAME bytes, paced by the session's buffered amount (the pose
 * tick continues it), so that it never makes the session a slow consumer.
 */

/**
 * Rooms of all issuers.
 */
export class Rooms {
    /**
     * @param {Object} options
     * @param {number} options.maxRoomPeers Global room capacity (VRROOM_SYNC_MAX_ROOM_PEERS).
     * @param {number} options.maxRooms VRROOM_SYNC_MAX_ROOMS.
     * @param {number} options.graceMs Away grace in ms.
     * @param {number} options.poseHz Pose tick rate (sent in welcome).
     * @param {Object} [options.hooks] Extension host ({emit}).
     * @param {Object} [options.livekit] LiveKit admin ({enabled, removeParticipant, setCanPublish, listParticipants}).
     * @param {number} [options.voiceFrom] Time in ms from which voice channels are compared with their rooms.
     * @param {Object} [options.log] Logger.
     * @param {function(): string} [options.epoch] Room instance epoch generator (tests inject one).
     */
    constructor({maxRoomPeers, maxRooms, graceMs, poseHz, hooks = null, livekit = null, log = null, epoch = newEpoch,
        voiceFrom = 0}) {
        this.maxRoomPeers = maxRoomPeers;
        this.maxRooms = maxRooms;
        this.graceMs = graceMs;
        this.poseHz = poseHz;
        this.hooks = hooks;
        this.livekit = livekit;
        this.log = log;
        this.voiceFrom = voiceFrom;
        this.makeEpoch = epoch;
        /** @type {Map<string, Object>} room key (iss \n room) → room */
        this.rooms = new Map();
        /** @type {Map<string, string>} iss \n sub → room key */
        this.index = new Map();
        this.seq = 0;
    }

    /**
     * Call an extension hook (never throws).
     *
     * @param {string} hook
     * @param {Object} view
     */
    emit(hook, view) {
        if (this.hooks) {
            this.hooks.emit(hook, view);
        }
    }

    /**
     * Room view for hooks.
     *
     * @param {Object} room
     * @returns {Object}
     */
    static roomView(room) {
        return {iss: room.iss, room: room.room, size: room.peers.size, max: room.max};
    }

    /**
     * Peer view for hooks.
     *
     * @param {Object} peer
     * @returns {Object}
     */
    static peerView(peer) {
        return {sub: peer.sub, name: peer.name, kind: peer.kind, present: peer.present === true,
            moderate: peer.moderate === true};
    }

    /**
     * Send a frame to every peer of a room that has a session, except one.
     *
     * @param {Object} room
     * @param {string} frame
     * @param {string|null} except Peer id to skip.
     */
    broadcast(room, frame, except) {
        for (const peer of room.peers.values()) {
            if (peer.sub !== except && peer.session) {
                peer.session.send(frame);
            }
        }
    }

    /**
     * Send welcome to a session that has just been attached to a peer.
     *
     * @param {Object} room
     * @param {Object} peer
     * @param {number} exp Session expiry (unix seconds).
     */
    sendWelcome(room, peer, exp) {
        const others = [...room.peers.values()].filter((other) => other.sub !== peer.sub);
        peer.session.send(Protocol.welcome({
            self: peer,
            max: room.max,
            peers: others,
            exp,
            posehz: this.poseHz,
            sculpt: {epoch: room.epoch, seq: room.seq},
            // present1 only for a session whose join token asked for presence receipts (src/session.js).
            receipts: peer.session.receipts === true,
            // rule1 only for a session whose join token asked for it.
            rules: peer.session.rules === true,
        }));
    }

    /**
     * Take a peer's rights from a verified token: whether they may present and moderate, and the activity's settings.
     * The newest token decides.
     *
     * @param {Object} peer
     * @param {Object} claims Verified join claims.
     * @returns {boolean} Whether something the others are told (present, moderate) changed.
     */
    static takeRights(peer, claims) {
        const present = claims.present === true;
        const moderate = claims.moderate === true;
        const changed = peer.present !== present || peer.moderate !== moderate;
        peer.present = present;
        peer.moderate = moderate;
        peer.teachermute = claims.teachermute === true;
        peer.onetoone = claims.onetoone !== false;
        return changed;
    }

    /**
     * A peer in the room renewed its token: its rights are those of the new token from now on, and the others hear of a
     * change.
     *
     * @param {Object} room
     * @param {Object} peer
     * @param {Object} claims Verified join claims of the same peer and room.
     */
    renew(room, peer, claims) {
        if (Rooms.takeRights(peer, claims)) {
            this.broadcast(room, Protocol.join(peer), peer.sub);
        }
    }

    /**
     * Admit a session whose hello token has been verified.
     *
     * @param {Object} session
     * @param {Object} claims Verified join claims ({iss, sub, room, name, kind, max, exp, present, moderate}).
     * @param {number} now ms
     * @returns {{ok: true}|{ok: false, code: number}} code 4503 (room full), 4504 (server full) or 4412 (a teacher
     *     removed this person from this room, which has not emptied since).
     */
    admit(session, claims, now) {
        const peerkey = claims.iss + '\n' + claims.sub;
        const key = claims.iss + '\n' + claims.room;
        const cap = Math.min(claims.max, this.maxRoomPeers);
        const previouskey = this.index.get(peerkey);
        const existing = this.rooms.get(key);
        if (existing && existing.banned.has(claims.sub)) {
            return {ok: false, code: CLOSE.REMOVED};
        }

        // Same peer, same room: a second tab or a reconnect within the away grace takes over.
        if (previouskey === key) {
            const room = this.rooms.get(key);
            const peer = room.peers.get(claims.sub);
            const old = peer.session;
            peer.session = session;
            peer.awayUntil = 0;
            const changed = Rooms.takeRights(peer, claims);
            // A new connection starts without ops: it asks for a replay first.
            peer.live = false;
            peer.replay = null;
            room.max = cap;
            session.attach(room, peer);
            if (old && old !== session) {
                old.kick(CLOSE.REPLACED);
            }
            this.sendWelcome(room, peer, claims.exp);
            if (changed) {
                this.broadcast(room, Protocol.join(peer), peer.sub);
            }
            if (room.muted.has(peer.sub)) {
                // A reconnect may come with a fresh voice token: the mute holds.
                this.applyMute(room, peer.sub, true);
            }
            return {ok: true};
        }

        // Capacity first, so a refused join leaves an existing presence elsewhere untouched.
        let room = this.rooms.get(key);
        if (!room) {
            const freed = previouskey !== undefined && this.rooms.get(previouskey).peers.size === 1 ? 1 : 0;
            if (this.rooms.size - freed >= this.maxRooms) {
                return {ok: false, code: CLOSE.BUSY};
            }
        } else if (room.peers.size >= cap) {
            return {ok: false, code: CLOSE.FULL};
        }

        // Same peer in another room: one live presence per user and activity.
        if (previouskey !== undefined) {
            const oldroom = this.rooms.get(previouskey);
            const oldpeer = oldroom.peers.get(claims.sub);
            const old = oldpeer.session;
            oldpeer.session = null;
            if (old) {
                old.kick(CLOSE.REPLACED);
            }
            this.remove(oldroom, oldpeer, 'replaced');
        }

        if (!room) {
            room = {
                key,
                iss: claims.iss,
                room: claims.room,
                max: cap,
                peers: new Map(),
                epoch: this.makeEpoch(),
                seq: 0,
                ring: {items: [], start: 0, first: 1, bytes: 0},
                // Teacher actions (moderate1), in memory until the room empties: people removed (refused with 4412, and
                // removed from the voice room again every REMOVE_REAPPLY_MS) and people muted (their voice publishing
                // stopped in LiveKit, applied again every MUTE_REAPPLY_MS).
                banned: new Set(),
                bannedAt: 0,
                muted: new Set(),
                mutedAt: 0,
                // When the voice channel was last compared with the room, and whether an answer is awaited.
                voiceAt: 0,
                voiceBusy: false,
            };
            this.rooms.set(key, room);
            this.emit('roomOpened', {room: Rooms.roomView(room)});
        }
        room.max = cap;
        const peer = {
            sub: claims.sub,
            name: claims.name,
            kind: claims.kind,
            present: claims.present === true,
            moderate: claims.moderate === true,
            teachermute: claims.teachermute === true,
            onetoone: claims.onetoone !== false,
            session,
            awayUntil: 0,
            pose: null,
            poseAt: 0,
            poseSeq: 0,
            state: null,
            live: false,
            replay: null,
        };
        room.peers.set(peer.sub, peer);
        this.index.set(peerkey, key);
        session.attach(room, peer);
        this.sendWelcome(room, peer, claims.exp);
        this.broadcast(room, Protocol.join(peer), peer.sub);
        this.emit('peerJoined', {room: Rooms.roomView(room), peer: Rooms.peerView(peer)});
        if (room.muted.has(peer.sub)) {
            // Muted by a teacher, left and came back: still muted until unmute or the room empties.
            this.applyMute(room, peer.sub, true);
        }
        return {ok: true};
    }

    /**
     * A joined session closed unexpectedly: the peer is away for the grace period.
     *
     * @param {Object} room
     * @param {Object} peer
     * @param {number} now ms
     */
    away(room, peer, now) {
        peer.session = null;
        if (this.graceMs <= 0) {
            this.remove(room, peer, 'timeout');
            return;
        }
        peer.awayUntil = now + this.graceMs;
    }

    /**
     * Remove a peer: tell the others, drop an empty room, remove the person from voice, call hooks.
     * The caller closes the peer's socket when needed.
     *
     * @param {Object} room
     * @param {Object} peer
     * @param {string} reason One of protocol LEAVE_REASONS.
     */
    remove(room, peer, reason) {
        if (room.peers.get(peer.sub) !== peer) {
            return;
        }
        room.peers.delete(peer.sub);
        const peerkey = room.iss + '\n' + peer.sub;
        if (this.index.get(peerkey) === room.key) {
            this.index.delete(peerkey);
        }
        for (const other of room.peers.values()) {
            if (other.session && other.session.seen) {
                other.session.seen.delete(peer.sub);
            }
        }
        this.broadcast(room, Protocol.leave(peer.sub, reason), peer.sub);
        this.emit('peerLeft', {room: Rooms.roomView(room), peer: Rooms.peerView(peer), reason});
        if (this.livekit && this.livekit.enabled) {
            // Voice presence follows room presence. Never rejects.
            this.livekit.removeParticipant(room.room, peer.sub);
        }
        if (room.peers.size === 0) {
            this.rooms.delete(room.key);
            this.emit('roomClosed', {room: Rooms.roomView(room)});
        }
    }

    /**
     * Store a peer's latest pose (already validated and re-encoded).
     *
     * @param {Object} peer
     * @param {string} pose Codec string.
     * @param {number} now ms
     */
    setPose(peer, pose, now) {
        this.seq += 1;
        peer.pose = pose;
        peer.poseAt = now;
        peer.poseSeq = this.seq;
    }

    /**
     * Store a peer's latest state and relay it to the others at once.
     *
     * @param {Object} room
     * @param {Object} peer
     * @param {string} state Codec string.
     */
    setState(room, peer, state) {
        peer.state = state;
        this.broadcast(room, Protocol.state(peer.sub, state), peer.sub);
        this.emit('stateChanged', {room: Rooms.roomView(room), peer: Rooms.peerView(peer), state});
    }

    /**
     * Relay a world message ("world1") to the others of the room at once, without storing it: the peer's stored
     * state (sent to late joiners in welcome) stays the last plain state, and no stateChanged hook runs.
     *
     * A receiver with more than SKIP_BUFFERED bytes waiting skips it, as it skips pose ticks: world messages can
     * add up to 30 a second from each sender, and a link that falls behind would otherwise reach MAX_BUFFERED and
     * be closed as slow. The browser running the scene sends a full snapshot every few seconds, so a receiver that
     * skipped some catches up with the next one.
     *
     * @param {Object} room
     * @param {Object} peer Sender.
     * @param {string} world Codec string of a world message.
     */
    relayWorld(room, peer, world) {
        const frame = Protocol.state(peer.sub, world);
        for (const other of room.peers.values()) {
            if (other !== peer && other.session && !(Number(other.session.bufferedAmount) > SKIP_BUFFERED)) {
                other.session.send(frame);
            }
        }
    }

    /**
     * A teacher action (moderate1, t 'x') from a peer: relayed to everyone else in the room (not stored) only when the
     * sender's Moodle token says they may moderate, and, for mute, unmute and remove, only when the target is in the
     * room and: someone who may not moderate; or, for mute and unmute, another moderator when the sender's token says
     * the activity lets teachers mute teachers (teachermute); or the sender themselves, for unmute only (a muted teacher
     * unmuting themselves). Nobody removes a moderator. The relay enforces mute
     * (LiveKit publishing stopped until unmute or the room empties) and remove (the person is closed with 4412, the
     * others told 'removed', and refused in this room until it empties).
     *
     * @param {Object} room
     * @param {Object} peer Sender.
     * @param {{do: string, to?: string}} action Decoded teacher action.
     * @param {string} clean Its codec string.
     * @returns {boolean} Whether it was relayed.
     */
    moderate(room, peer, action, clean) {
        if (peer.moderate !== true) {
            return false;
        }
        let target = null;
        if (TARGETED.includes(action.do)) {
            target = typeof action.to === 'string' ? room.peers.get(action.to) : undefined;
            if (!target) {
                return false;
            }
            if (target === peer) {
                if (action.do !== 'unmute') {
                    return false;
                }
            } else if (target.moderate === true && (action.do === 'remove' || peer.teachermute !== true)) {
                return false;
            }
        }
        this.broadcast(room, Protocol.state(peer.sub, clean), peer.sub);
        if (action.do === 'mute') {
            room.muted.add(target.sub);
            this.applyMute(room, target.sub, true);
        } else if (action.do === 'unmute') {
            if (room.muted.delete(target.sub)) {
                this.applyMute(room, target.sub, false);
            }
        } else if (action.do === 'remove') {
            room.banned.add(target.sub);
            room.muted.delete(target.sub);
            const session = target.session;
            target.session = null;
            if (session) {
                session.kick(CLOSE.REMOVED, 'removed');
            }
            this.remove(room, target, 'removed');
        }
        return true;
    }

    /**
     * Stop or allow a person's voice publishing in LiveKit (when the LiveKit admin settings are given).
     *
     * @param {Object} room
     * @param {string} sub
     * @param {boolean} muted
     */
    applyMute(room, sub, muted) {
        if (this.livekit && this.livekit.enabled && typeof this.livekit.setCanPublish === 'function') {
            // Never rejects.
            this.livekit.setCanPublish(room.room, sub, !muted);
        }
    }

    /**
     * Compare a room's voice channel with the room: whoever is in the channel but not in the room (someone who never
     * joined it, who left, whose access ended or whom a teacher removed) is removed from it, and someone muted who may
     * publish again (after connecting anew) is stopped. A browser connects to the voice channel only after the room
     * welcomed it, so nobody who is still joining is touched. Without an answer nothing is done.
     *
     * @param {Object} room
     * @returns {Promise<void>} Never rejects.
     */
    async checkVoice(room) {
        room.voiceBusy = true;
        try {
            const people = await this.livekit.listParticipants(room.room);
            // The room as it is now, not as it was when the question was sent.
            if (people === null || this.rooms.get(room.key) !== room) {
                return;
            }
            for (const {identity, canPublish} of people) {
                if (!room.peers.has(identity)) {
                    this.livekit.removeParticipant(room.room, identity);
                } else if (canPublish && room.muted.has(identity)) {
                    this.applyMute(room, identity, true);
                }
            }
        } finally {
            room.voiceBusy = false;
        }
    }

    /**
     * Relay a state to one peer of the same room (not stored).
     *
     * @param {Object} room
     * @param {Object} peer Sender.
     * @param {string} to Receiver's peer id.
     * @param {string} state Codec string.
     * @returns {boolean} Whether it was sent.
     */
    sendStateTo(room, peer, to, state) {
        const target = room.peers.get(to);
        if (!target || target === peer || !target.session) {
            return false;
        }
        target.session.send(Protocol.state(peer.sub, state));
        return true;
    }

    /**
     * Number of ops a room's ring holds.
     *
     * @param {Object} room
     * @returns {number}
     */
    static ringSize(room) {
        return room.ring.items.length - room.ring.start;
    }

    /**
     * Drop the oldest op of a room's ring.
     *
     * @param {Object} room
     */
    static dropOldest(room) {
        const ring = room.ring;
        ring.bytes -= ring.items[ring.start].length;
        ring.items[ring.start] = undefined;
        ring.start += 1;
        ring.first += 1;
        if (ring.start >= RING_COMPACT && ring.start * 2 >= ring.items.length) {
            ring.items = ring.items.slice(ring.start);
            ring.start = 0;
        }
    }

    /**
     * Sequence an op (already shape-checked): give it the next number, keep it in the ring and send it
     * to every live peer of the room, the sender included.
     *
     * @param {Object} room
     * @param {Object} peer Sender, the op's author.
     * @param {string} op Op string from sculptcodec.checkOp().
     * @returns {number} The op's sequence number.
     */
    appendOp(room, peer, op) {
        room.seq += 1;
        const n = room.seq;
        const entry = Protocol.opEntry(n, peer.sub, op);
        const ring = room.ring;
        ring.items.push(entry);
        ring.bytes += entry.length;
        while (Rooms.ringSize(room) > RING_MAX_OPS || ring.bytes > RING_MAX_BYTES) {
            Rooms.dropOldest(room);
        }
        const frame = Protocol.ops([entry]);
        for (const other of room.peers.values()) {
            if (other.live && other.session) {
                other.session.send(frame);
            }
        }
        return n;
    }

    /**
     * A peer asks for every op after `from`. Any replay of the peer in progress is replaced, and the
     * peer receives no live ops until this one has completed.
     *
     * @param {Object} room
     * @param {Object} peer
     * @param {number} from Integer ≥ 0.
     */
    requestReplay(room, peer, from) {
        peer.live = false;
        peer.replay = {next: from + 1};
        this.pumpReplay(room, peer);
    }

    /**
     * Continue a peer's replay while its session's buffer allows: ops frames of at most
     * MAX_REPLAY_FRAME bytes, then replayed (the peer becomes live), or gap when the ring no longer
     * holds the next op.
     *
     * @param {Object} room
     * @param {Object} peer
     */
    pumpReplay(room, peer) {
        const session = peer.session;
        const job = peer.replay;
        if (!job || !session) {
            return;
        }
        const ring = room.ring;
        const overhead = Protocol.REPLAY_START.length + Protocol.OPS_END.length;
        for (;;) {
            if (job.next > room.seq) {
                peer.replay = null;
                peer.live = true;
                session.send(Protocol.replayed(room.seq));
                return;
            }
            if (job.next < ring.first) {
                // Evicted before or while replaying (or the ring is empty: first = seq + 1).
                peer.replay = null;
                session.send(Protocol.gap(job.next - 1, ring.first));
                return;
            }
            if (session.bufferedAmount > SKIP_BUFFERED) {
                return;
            }
            const entries = [];
            let size = overhead;
            let index = ring.start + (job.next - ring.first);
            while (index < ring.items.length) {
                const entry = ring.items[index];
                const extra = entry.length + (entries.length > 0 ? 1 : 0);
                if (entries.length > 0 && size + extra > Protocol.MAX_REPLAY_FRAME) {
                    break;
                }
                entries.push(entry);
                size += extra;
                index += 1;
            }
            job.next += entries.length;
            session.send(Protocol.ops(entries, true));
        }
    }

    /**
     * Remove peers whose away grace has run out, apply teachers' removals and mutes to the voice room again, and compare
     * the voice channels with their rooms.
     *
     * @param {number} now ms
     */
    sweep(now) {
        const expired = [];
        for (const room of this.rooms.values()) {
            for (const peer of room.peers.values()) {
                if (!peer.session && peer.awayUntil > 0 && peer.awayUntil <= now) {
                    expired.push([room, peer]);
                }
            }
        }
        for (const [room, peer] of expired) {
            this.remove(room, peer, 'timeout');
        }
        const voice = this.livekit && this.livekit.enabled && typeof this.livekit.listParticipants === 'function' &&
            now >= this.voiceFrom;
        // Removals and mutes are applied again while they last.
        for (const room of this.rooms.values()) {
            const strict = room.banned.size > 0 || room.muted.size > 0;
            if (voice && !room.voiceBusy && (strict || now - room.voiceAt >= VOICE_CHECK_MS)) {
                room.voiceAt = now;
                this.checkVoice(room);
            }
            if (room.banned.size > 0 && now - room.bannedAt >= REMOVE_REAPPLY_MS && this.livekit && this.livekit.enabled) {
                room.bannedAt = now;
                for (const sub of room.banned) {
                    // Never rejects; someone who is not in the voice room is a normal answer.
                    this.livekit.removeParticipant(room.room, sub);
                }
            }
            if (room.muted.size > 0 && now - room.mutedAt >= MUTE_REAPPLY_MS) {
                room.mutedAt = now;
                for (const sub of room.muted) {
                    if (room.peers.has(sub)) {
                        this.applyMute(room, sub, true);
                    }
                }
            }
        }
    }

    /**
     * Pose tick: one poses frame per joined session with the poses changed since its last tick. A session that reads too
     * slowly is closed, also when its peer is alone in the room.
     *
     * @param {number} now ms
     */
    tick(now) {
        const slow = [];
        for (const room of this.rooms.values()) {
            for (const peer of room.peers.values()) {
                if (peer.replay) {
                    this.pumpReplay(room, peer);
                }
            }
            for (const receiver of room.peers.values()) {
                const session = receiver.session;
                if (!session || !session.seen) {
                    continue;
                }
                const buffered = Number(session.bufferedAmount) || 0;
                if (buffered > MAX_BUFFERED) {
                    slow.push(session);
                    continue;
                }
                if (buffered > SKIP_BUFFERED || room.peers.size < 2) {
                    continue;
                }
                const batch = [];
                for (const sender of room.peers.values()) {
                    if (sender === receiver || !sender.pose) {
                        continue;
                    }
                    const last = session.seen.get(sender.sub);
                    if (last === undefined) {
                        session.seen.set(sender.sub, sender.poseSeq);
                        if (now - sender.poseAt <= POSE_KEEP_MS) {
                            batch.push([sender.sub, sender.pose]);
                        }
                    } else if (sender.poseSeq > last) {
                        session.seen.set(sender.sub, sender.poseSeq);
                        batch.push([sender.sub, sender.pose]);
                    }
                }
                if (batch.length > 0) {
                    session.send(Protocol.poses(batch));
                }
            }
        }
        for (const session of slow) {
            session.fail(CLOSE.SLOW);
        }
    }

    /**
     * Counts for the summary log line.
     *
     * @returns {{rooms: number, peers: number, away: number}}
     */
    counts() {
        let peers = 0;
        let away = 0;
        for (const room of this.rooms.values()) {
            peers += room.peers.size;
            for (const peer of room.peers.values()) {
                if (!peer.session) {
                    away += 1;
                }
            }
        }
        return {rooms: this.rooms.size, peers, away};
    }
}
