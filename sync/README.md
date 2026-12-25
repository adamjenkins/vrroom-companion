# vrroom-sync

The room sync service of the vrroom-companion stack (install guide: `../README.md`). Node 22, one
dependency (`ws`), WebSocket subprotocol `vrroom-sync.1` on `/sync`.

- `src/` — the service (`server.js` is the entry point).
- `test/` — `node --test test/*.test.js` (`npm test`).
- `extensions/` — the in-process extension point (`extensions/README.md`).

## Before each push: the codec copy

`src/codec.js` is `moodle-mod_vrroom`'s `runtime/builtin/amd/src/live/codec.js` with a three-line header. A field
added there (a pose's `pt`, a state's `rd`, `rl`, `hc`) is dropped by this relay until the copy is taken again, and
companion rooms silently lose it. Before each push, and after any mod_vrroom change to that file:

```sh
cd sync
# mod_vrroom checked out next to this repo; otherwise also VRROOM_CODEC_ORIGINAL=<path to its live/codec.js>
VRROOM_CODEC_REQUIRED=1 node --test test/protocol.test.js
```

`test/protocol.test.js` fails when the copy differs from the original, naming the fields the original reads that the
copy does not and the first line that differs. Without `VRROOM_CODEC_REQUIRED=1` it is skipped, with the reason, when no
original is found (the full suite in CI). To take the copy again: keep the first line (update the commit and feature
list it names), lines 2 and 3, then the original's text unchanged; add a test of the new field through a room
(`test/pointer.test.js`, `ready.test.js`, `role.test.js`, `helpcarry.test.js` are the pattern).

### The makerspace's kinds of change

`src/sculptcodec.js` lists the kinds of change `moodle-mod_vrmakerspace` sends (its `js/engine/ops.js`, `KINDS`); a kind it
does not know is dropped and counts as malformed. Before each push, and after any new kind there:

```sh
# mod_vrmakerspace checked out next to this repo; otherwise also VRMAKERSPACE_OPS_ORIGINAL=<path to its js/engine/ops.js>
VRMAKERSPACE_OPS_REQUIRED=1 node --test test/sculptcodec.test.js
```

## Collaborative sculpting extension

The same protocol version carries the operations of the collaborative making activity
(`mod_vrmakerspace`, group work through the companion service): sculpting the clay and modelling the
polygon mesh. The additions are backwards compatible: VR room clients never send the new frames and
ignore the new `sculpt` key of `welcome`, and a client that never asks for a replay never receives an
op.

**Update the relay before people model in group work.** A relay older than the mesh kinds treats a
mesh op as a malformed frame and drops it: the person who made the change still sees it, nobody else
ever does, and it is gone when the page reloads. Twenty malformed frames in a row also close the
session with 4000. Clay ops are not affected.

### Room instance

Every room instance has an **epoch**, 16 random lowercase hex characters, and an op sequence number
**seq**, 0 when the room is created. A room is a new instance when it is created after it emptied
(everyone left, or the last away grace ran out), so it gets a new epoch and starts again at seq 0.
A peer that comes back within the away grace finds the same instance.

`welcome` gains `sculpt: {epoch, seq}`.

### Frames

Client to server:

| Frame | Rules |
|---|---|
| `{t: 'op', d}` | `d` a string of at most 1024 characters holding a JSON object whose `k` is one of `add carve smooth grab twist inflate pinch flatten shape cutshape end undo redo lock unlock save` or the mesh kinds `msel mprim mxf mext minset mbevel mloop mmerge mdel mfill mflip mmirror mbake`, or the molecule kinds `qadd qbond qdel qfill`; known keys only are kept (see Rules). The whole frame is at most 2048 bytes (other frames keep the 4096-byte limit). 60 ops per second per session, burst 120. |
| `{t: 'replay', from}` | `from` an integer ≥ 0: send every op with `n > from`. 1 per second, burst 5. |

Server to client:

| Frame | Meaning |
|---|---|
| `{t: 'ops', ops: [{n, p, d}]}` | Live ops, to every live peer of the room **including the sender**. `n` sequence number, `p` peer id of the sender (the op's author), `d` the op. |
| `{t: 'ops', r: 1, ops: [...]}` | Ops of a replay, in sequence order, in frames of at most 512 KB. |
| `{t: 'replayed', seq}` | The replay is complete up to `seq`; live ops follow. Also the whole answer when `from ≥ seq`. |
| `{t: 'gap', from, first}` | The ring no longer holds op `from + 1`. `first` is the oldest `n` held, or `seq + 1` when the ring is empty. |
| `{t: 'error', code: 'ratelimited'}` | An op (not sequenced, send it again later) or a replay request over its rate limit. |

### Rules

- **Shape check only** (`src/sculptcodec.js`): the op must be a JSON object with a known kind and
  well-typed fields — `s`, `i`, `t`, `m`, `n` integers 1..2147483647; `p`, `d`, `x`, `sc` arrays of
  three finite numbers; `r`, `st`, `g` finite numbers; `sh`, `tx`, `md`, `sm` printable ASCII strings
  of at most 40 characters; `ids` an array of safe non-negative integers (mesh element ids, up to
  2^53 − 1), `e` two of them; `a` (if present) a string of at most 40 characters. Value ranges are
  checked by every client, which applies ops through the same deterministic code. The op
  is rebuilt from the known keys in contract order (`k s i p r st d x g t m sh tx md sm ids e n sc`)
  **without `a`**: the author is the sender's peer id `p`, never what a browser claims. Unknown keys
  are dropped. A malformed op counts as a malformed frame (20 in a row close the session with 4000).
- **Sequencing:** the server gives each accepted op `n = ++seq` and appends `{n, p, d}` to the room's
  ring, which keeps at most **50 000 ops and 16 MB** of serialised entries, dropping the oldest.
- **Live delivery** starts when a replay the peer asked for has completed. Until then, and while a
  replay runs, the ops reach the peer through the replay, so every peer sees each op exactly once and
  in sequence order. A new connection (also a reconnect within the away grace) starts without live
  ops; a new replay request replaces one in progress.
- **Pacing:** a replay sends frames while the session's unsent data is below 256 KB and continues on
  the next pose tick, so a long replay never makes the session a slow consumer (4008). When ops it
  still had to send are dropped from the ring meanwhile, it ends with `gap`.
- **Rate limits:** op frames take from their own bucket (60/s, burst 120), not from the all-frames
  bucket (80/s), so sculpting does not starve poses and states. Dropped ops count towards the abuse
  limit (400 drops within 10 s close the session with 4429).
- The ring lives in memory only, like everything else; it is gone when the room is empty.

A late joiner loads the latest snapshot from Moodle, compares its epoch with `welcome.sculpt.epoch`,
and asks for `replay {from: <snapshot seq>}` on a match, `replay {from: 0}` otherwise; on `gap` it
asks the leader to save (`{k: 'save'}` op) and loads the newer snapshot. The snapshot holds the clay,
the mesh and everyone's selection; the relay never reads it.

## Hands (feature `hands1`)

Poses may carry an optional gesture key `g: [lg, la, rg, ra]` (`src/codec.js`, the same text as
`moodle-mod_vrroom`'s `runtime/builtin/amd/src/live/codec.js`; `test/protocol.test.js` fails when the two
differ: "Before each push" above). Per hand: a gesture code (0 open, 1 point, 2 grip,
3 pinch; any other value reads as 0) and a trigger amount 0..1 with 2 decimals. It is kept only for a
`vr`, `mr` or `ar` pose with at least one hand; an absent hand's pair is `0, 0`. A `g` that is not a list
of four is left out, and the pose still counts: a bad `g` never counts as a malformed frame.

Hands `l` and `r` are in a grip-space frame (-Z along the index finger, +Y out of the back of the hand).
Their length never changes: a relay that does not know `g` drops it and keeps relaying the pose, and a
browser that does not know `g` ignores it. `welcome` and the `/v1/challenge` answer list
`features` (`hands1` among them) so that browsers and Moodle can tell whether gestures are relayed; the full list is
`FEATURES` in `src/protocol.js`.

## The person menu (features `follow1`, `message1`, `moderate1`, `onetoone1`)

- **Following** (`follow1`): a plain state may carry `fl`, the peer someone follows, and `nf`, up to 8 peers who may
  not follow them. Stored and relayed like the rest of the state.
- **Messages** (`message1`): a state frame **addressed** with `to` may carry `{t: 'm', to, x, n}` (`x` 1-280
  characters, at most 1400 bytes encoded). It goes to that one person only, when they are in the sender's room and
  the message's own `to` matches the frame's; otherwise it is dropped. It is never broadcast, stored or logged. Its
  own bucket: 1 a second, burst 3. Whether the receiver has blocked the sender in Moodle is for the receiver's
  browser to apply: those per-viewer facts come from Moodle (vrroomruntime_companion), never through this relay.
- **Teacher actions** (`moderate1`): a state frame may carry `{t: 'x', do, to?, sc?, at?, n}` (`do`: `bring`,
  `mute`, `unmute`, `remove`, `follow`, `unfollow`). It is relayed to everyone else in the room, never stored, and
  only from a peer whose join token carries `moderate: true` (Moodle signs it for `mod/vrroom:moderate`; welcome and
  join show it as `moderate: true`). `mute`, `unmute` and `remove` must name someone in the room who may not
  moderate, with two exceptions: when the sender's token carries `teachermute: true` (the activity's "Teachers may
  mute other teachers"), `mute` and `unmute` may name another moderator; and a moderator may `unmute` themselves. A
  moderator is never removed. Anything else is dropped. Its own bucket: 2 a second, burst 5. The relay enforces two
  of them:
  - `mute`: LiveKit's UpdateParticipant stops that person publishing (`canPublish: false`; the other permissions as
    Moodle's room token grants them), applied again every 10 seconds and when they rejoin, because a fresh voice token
    from Moodle would allow it again; `unmute` allows it. While somebody is muted the voice channel is looked at every
    second, and a muted person who connected to it anew is stopped then, so about a second of speech can get through
    each time. This needs `LIVEKIT_API_URL`, `LIVEKIT_API_KEY` and
    `LIVEKIT_API_SECRET` (the challenge's `livekitadmin`); without them only the browsers keep the mute.
  - `remove`: the person's connection is closed with 4412 `removed`, the others get `leave` with reason `removed`,
    the person leaves the voice room, and joining that room again is refused with 4412 (logged as `join_refused`
    reason `removed`). The removal from the voice room is applied again every 10 seconds while it lasts.
  Mutes and removals are kept in memory for the room and forgotten when it empties.
- **The voice channel follows the room.** With the LiveKit admin settings the relay asks LiveKit about every 2 seconds
  who is in the voice channel of each of its rooms (`ListParticipants`; every second while somebody there is muted or
  removed) and removes whoever is not in the room: someone who never opened `/sync`, who left, or whose token ran out.
  Browsers connect to voice only after `welcome`. For 30 seconds after a start of the service nobody is removed, because
  browsers are still reconnecting. A LiveKit that does not answer changes nothing.
- **A renewed token replaces the rights.** `auth` takes `present`, `moderate`, `teachermute` and `onetoone` from the new
  token; the others get a `join` frame for that person when `present` or `moderate` changed.
- **One-to-one talk** (`onetoone1`): a state frame addressed with `to` may carry `{t: 'o', do, to, n}` (`do`:
  `invite`, `accept`, `decline`, `end`), relayed like a message to that one person only (its own bucket: 1 a second,
  burst 3); a plain state may carry `ot`, the talk partner. When the sender's token carries `onetoone: false`
  (the activity's "One-to-one talk" off), requests are dropped and `ot` is left out of their states. The relay
  does not touch the audio: the two partners' browsers keep it between them with LiveKit's publisher-side track
  subscription permissions (vrroomruntime_companion's transport), which the voice server enforces against every
  other client.
- **Group talk** (`group1`): a plain state may carry `go`, the id of the group talk orb the person is in (letters,
  digits, `_` and `-`, up to 64; a bad id is left out). The relay passes it on like any other state key and does not
  touch the audio: the members' browsers keep it within the group, as for one-to-one talk.

## Flying and poking (features `fly1`, `poke1`)

A plain state may carry `fm`, how someone flies (`'fly'`, stopped by walls, or `'noclip'`, through them; left out on
the ground), and `pk`, the last poke they gave: `{p, at, d, s, n, b}` (`src/codec.js` `statePoke`: the target, a
peer id or `c:` and a room character's id; where it hit, within 3 m of the target's feet; the push direction, a unit
vector; when, on the sender's clock in ms; a counter; the bubble shown, -1 to 9). Both are stored and relayed like the
rest of the state. A state whose `pk.n` differs from the last one relayed from that connection is a new poke and also
takes from the `poke` bucket, 4 a second (burst 4); over it, the whole state is dropped. Anything outside these bounds
is left out by the codec. An older relay leaves both out, so browsers send them only when `welcome.features` lists
`fly1` / `poke1`.

## Shared worlds (feature `world1`)

A `state` frame may carry a world message instead of a state: `d` holds `{t: 'w', sc, n, f?, aw?, pt?, b?, h?, s?, c?,
i?}` (`src/codec.js`: the scene, the sender's counter, a full-snapshot flag, a "stops driving now" flag, the part of a
snapshot sent in parts, and
the shared bodies, holds, shared state, characters and intents), at most 1800 bytes (plain states stay at 512 bytes).
The relay checks and rebuilds it with the codec like any state, then:

- relays it at once to everyone else in the room, or only to `to` when the frame names a peer;
- leaves out, in a relay to everyone, anyone whose link has more than 256 KB waiting, as for pose ticks: a link that
  falls behind is not then closed as slow (4008), and the next full snapshot from the browser running the scene
  brings it up to date;
- **never stores it**: the sender's stored state, sent to late joiners in `welcome`, stays its last plain state, and
  the extensions' `stateChanged` hook does not run;
- takes it from its own rate bucket, 30 per second (burst 60), not the 4-per-second state bucket. The all-frames
  bucket is 80 per second (burst 160), so poses (20/s) and world messages fit together.

A world message the codec refuses (also one over 1800 bytes) counts as a malformed frame. Which scene a message
belongs to (`sc`) is the browsers' business; the relay does not read it.

## Presence receipts (feature `present1`)

Moodle never sees the relay's connections, so the relay vouches for them with **presence receipts**. They are
**opt-in per session**, so that neither an older Moodle client with this relay nor a newer one with an older relay
ever sees an error, only no receipts:

- `present1` is **not** in the global `FEATURES` list: `/healthz`, the `/v1/challenge` answer and an ordinary
  `welcome` list the same 16 features as before.
- A join token with the claim `receipts: true` (vrroomruntime_companion signs it in every join token of a client that
  forwards receipts) asks for them. That session's own `welcome` lists `present1` after the 16 (`PRESENT_FEATURE`,
  `src/protocol.js`), and only that session gets receipts. A token without the claim (or with anything but `true`)
  gets neither, and no frame type it does not know.

Each such connected peer of kind `attempt` (a student's attempt; a teacher's `preview` gets none) gets a receipt in a
server frame sent to that peer alone:

| Frame | Meaning |
|---|---|
| `{t: 'present', receipt}` | `receipt` is an HS256 JWT signed with the shared secret (`VRROOM_SYNC_SECRET`, the key of the join tokens), header `{typ: 'JWT', alg: 'HS256'}`, claims `{iss, aud: 'vrroom-moodle', vrroom: 'present', sub, room, iat, exp, v: 1}`. |

- `sub` and `room` are the peer id and room id of the verified join token of the room the relay holds the peer in now;
  `iss` is that token's issuer (the Moodle site; left out when empty); `exp` is `iat + 120`.
- The first receipt comes about a second after the peer joins (the deadline sweep runs every second, so within about
  2 s), then one every 30 s (`PRESENT_EVERY_MS`, `src/session.js`) while its connection is open and its join token
  valid. They stop when the peer leaves, its connection drops, it is replaced or removed, or its token runs out.
- The browser passes each receipt to Moodle (vrroomruntime_companion's web service
  `vrroomruntime_companion_present`), which checks the signature, the audience and purpose, the lifetime, that `sub` is
  the caller's own peer id in that activity and that `room` is a room the caller may join now, then records the
  person's presence in their attempt at `iat`. Its audience is Moodle's, never the relay's: a receipt is never taken
  for a join token here (audience `vrroom-sync`, purpose `join`), and a join token never for a receipt there.
- Receipts are not logged. An older relay ignores the `receipts` claim, sends none and never lists `present1`, so the
  browser forwards nothing and Moodle records no presence.

## House rules' let-throughs (feature `rule1`)

A student at a house rule's role-play place can let someone through the rule's zone (mod_vrroom 0.2.8). In a companion
room this works as in a built-in mesh room, opt-in per session like `present1`:

- `rule1` is **not** in the global `FEATURES` list. A join token with the claim `rules: true` (vrroomruntime_companion
  signs it in every join token of a client that knows let-throughs) gets `rule1` in that session's own `welcome`
  (`RULE_FEATURE`, `src/protocol.js`). A token without it gets the 16 features of before, so a Moodle plugin of 0.2.4 or
  older, which accepts at most 16, still connects.
- A let-through (`{t: 'r', do: 'clear', to, r, n}`, the codec's `rule1` message) is relayed only from a session that
  asked for `rule1`, only to the one person it names and only in the sender's room; never stored, never broadcast
  (`src/session.js`). The receiving browser checks that the sender stands at the rule's role-play place.

## Diagnostics

- `join_refused` (warn, `reason`, `suppressed`): a refused connection or hello, at most one line per
  reason a minute. Reasons: `shape`, `signature`, `issuer`, `purpose`, `claims`, `expired`, `times`
  (token checks, `src/jwt.js`), `origin`, `subprotocol`, `busy` (upgrade), `protocol` (a frame other
  than hello first), `full`, `busy` (room or service capacity).
- `session_protocol` (warn, reason `malformed`): 20 malformed frames in a row closed a session (4000,
  reason text `protocol`).
- `livekit_list_failed` (debug): LiveKit gave no list of a voice channel's people.
- `livekit_status` (info when `ok`, warn otherwise): the LiveKit probe (`ListRooms`, once a minute,
  only when the LiveKit API URL, key and secret are set) changed state.
- `/healthz`: `{status, service, protocol, version, features, livekit, uptime}`, HTTP 200 while running;
  `status` is `degraded` when LiveKit is `incomplete`, `unauthorised` or `unreachable`. The challenge
  answer carries the same `status` block plus `rooms` and `peers`.
- Pre-flight keys for Moodle (`/v1/challenge` answer): `origin` is `allowed` when browsers from the
  token's issuer (`new URL(iss).origin`) may open the socket, `refused` when that origin is missing from
  `VRROOM_SYNC_ORIGINS` (the browser would get HTTP 403); `limits` is `{peers, rooms}`, the per-room and
  total room caps (`VRROOM_SYNC_MAX_ROOM_PEERS`, `VRROOM_SYNC_MAX_ROOMS`).
- `refused` in the challenge answer: `{minutes: 60, total, reasons: {reason: count}}`, the refusals of the last hour
  (the current minute and the 59 before it) per reason, nonzero reasons only, including those the log left out.
  The reasons are those of the `join_refused` lines (`src/diagnostics.js` `REFUSAL_REASONS`), plus `malformed`
  (a joined browser closed after 20 frames its codec refused) and `other`. Counts only: no ids, names, addresses
  or times. They cover the whole service, so every Moodle site sharing one companion sees the same counts (a refused
  token cannot be tied to a site). Kept in memory, at most 60 minutes of counters; a restart starts again from zero.
- `/healthz` answers CORS for allowed origins only (`Access-Control-Allow-Origin` echoed, `Vary: Origin`,
  GET, no credentials; `OPTIONS` answers 204), so a Moodle page can check from the student's own browser
  that the companion is reachable. The challenge and every other path send no CORS headers.

## Local end-to-end run

`node tools/e2e-local.mjs` (from `sync/`, after `npm ci`; `E2E_PORT` sets the port, default 18090) starts
the real service process on 127.0.0.1 with a throw-away secret and a 2-second grace time, then plays
Moodle (health, CORS, the challenge MAC and its pre-flight keys) and two browsers in one room (welcome
features, a VR pose with both hands and gestures, a desktop pose, a state, a drop-out inside the grace
time, a real drop-out after it, a wrong secret and a foreign origin). It prints one PASS/FAIL line per
check, stops the service at the end and exits 1 on any failure. It needs neither Moodle nor LiveKit, so
voice is not exercised.
