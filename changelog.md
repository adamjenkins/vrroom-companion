# Changelog

All notable changes to this stack are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security

- `ws` 8.23.1 → 8.23.4 (`sync/package.json`, `package-lock.json`): GHSA-rx28-c24h-x234 and GHSA-25qv-j4h4-x525 (high; `npm
  audit` did not report them). `maxFragments` 16 (`MAX_FRAGMENTS`) and `closeTimeout` 5 s in `sync/src/server.js`. Tests:
  `test/dependencies.test.js`, `test/server.test.js`.
- LiveKit image `v1.13.11` → `v1.14.1` in `compose.yaml`, `.env.example` (`LIVEKIT_TAG`), `quadlet/vrroom-livekit.container` and
  README.md (livekit/livekit#5335). Existing `.env` files keep their own `LIVEKIT_TAG` and must be changed. Test:
  `test/setup.test.js` (one version everywhere, at least 1.14.0).
- `Rooms.checkVoice()`: the people LiveKit lists in a voice room (`listParticipants()`, `ListParticipants`) who are not in
  `room.peers` are removed, and someone muted who may publish is stopped, every `VOICE_CHECK_MS` (every sweep while someone is
  muted or removed), not in the first `VOICE_START_GRACE_MS` (30 s) after a start. Tests: `test/voice.test.js`.
- `auth` replaces `present`, `moderate`, `teachermute` and `onetoone` (`Rooms.renew()`, `Rooms.takeRights()`); the others get
  `join` when `present` or `moderate` changed. Test: `test/moderate.test.js`.
- `/v1/challenge` verifies the token before it takes from the rate limit, one bucket per issuer. Test: `test/challenge.test.js`.
- At `VRROOM_SYNC_MAX_PENDING` the oldest connection without a hello is cut; the newcomer is no longer refused with 503. nginx
  example: `limit_req` and `limit_conn` on `/sync`. Test: `test/server.test.js`.
- `Rooms.tick()` closes a slow consumer (4008) also when it is alone in its room. Test: `test/rooms.test.js`. Memory limits in
  `compose.yaml` (`mem_limit`) and both Quadlet units (`MemoryMax`).
- README "Several Moodle sites" and a warning in `scripts/setup.sh`: only sites with the same administrators may share a stack.
  Test: `test/setup.test.js`.

### Changed

- The image's Node.js base is `node:22.24.0-alpine3.25` (was 22.23.5).

## [0.2.4] - 2026-12-24

### Added

- Op kinds `qadd`, `qbond`, `qdel` and `qfill` (mod_vrmakerspace molecule builder, its branch `feat/molecules`) in
  `sync/src/sculptcodec.js` `OP_KINDS`; they use only keys the codec already keeps (`sh`, `ids`, `e`, `n`, `p`), under
  the same size limit (1024 characters) and the same `op` bucket (60/s, burst 120). Test: `sync/test/sculptcodec.test.js`.
- A drift check of the op kinds against mod_vrmakerspace's `js/engine/ops.js` (`VRMAKERSPACE_OPS_ORIGINAL`, or a checkout
  next to this one; required with `VRMAKERSPACE_OPS_REQUIRED=1`), which also passes its own molecule ops through
  `checkOp()`. `sync/README.md` "The makerspace's kinds of change".

### Fixed

- `Rooms.sweep()` applies a teacher's removal to the LiveKit room again every `REMOVE_REAPPLY_MS` (10 s) while it lasts, as
  it does a mute; only people a teacher removed are affected. Test: `sync/test/moderate.test.js`.

### Changed

- The codec copy is re-synced from mod_vrroom's release/0.2.9 (2d1d4631): only the description of an actor's `st` changed; what
  the codec accepts is unchanged.
- Version 0.2.4 in `sync/package.json`, `SERVER_VERSION`, the image tag (compose, Quadlet, Containerfile, README).

## [0.2.3] - 2026-12-15

### Added

- Feature `present1`, opt-in per session (not in `FEATURES`, so `/healthz`, `/v1/challenge` and a plain `welcome`
  still list 16): a join token with the claim `receipts: true` gets `present1` after the 16 in its own `welcome`
  (`PRESENT_FEATURE`). Each such peer of kind `attempt` gets `{t: 'present', receipt}`, alone, about 1-2 s after
  joining and then every `PRESENT_EVERY_MS` (30 s) while its connection and token last. The receipt is an HS256 JWT
  with the shared secret, audience `vrroom-moodle`, purpose `present`, `sub` and `room` from its verified join token,
  `exp = iat + 120` (`src/jwt.js`, `src/session.js`). Receipts are not logged. Tests: `test/present.test.js`.
- Feature `rule1`, opt-in per session the same way (claim `rules: true`, `RULE_FEATURE`): a let-through
  `{t: 'r', do: 'clear', to, r, n}` is relayed only from a session that asked for it, only to the one peer it names,
  in the sender's room; never stored or broadcast. A token without the claim still gets the 16 features, so
  vrroomruntime_companion 0.2.4 and older (at most 16) still connect. Tests: `test/rule.test.js`.
- Codec drift check in `test/protocol.test.js`: the original from `VRROOM_CODEC_ORIGINAL` or a sibling mod_vrroom
  checkout; required with `VRROOM_CODEC_REQUIRED=1`; a failure names the fields the original reads and the copy
  does not, and the first line that differs. `sync/README.md` "Before each push: the codec copy".

### Changed

- The codec copy is re-synced from mod_vrroom (099f044, dc8c28c, 56ab559, 7329bff, 6976a76): the let-through
  message `rule1`; exhibit simulations up to 16 numbers; the pose's pointer `pt`; the state's `rd` (ready to drive),
  `rl` (held role), `hc` (helping to carry) and `ft` (facing the way one walks). Tests: `test/pointer.test.js`,
  `ready.test.js`, `role.test.js`, `helpcarry.test.js`, `facetravel.test.js`.
- Version 0.2.3 in `sync/package.json`, `SERVER_VERSION`, the image tag (compose, Quadlet, Containerfile, README).

## [0.2.2] - 2026-12-06

### Added

- Feature `world1` (for mod_vrroom 0.2.6): a `state` frame may carry a world message `{t: 'w', sc, n, f?, aw?, pt?, b?,
  h?, s?, c?, i?}` (the shared bodies, holds, shared state, characters and intents of a scene), checked by `src/codec.js`
  (copied from mod_vrroom's `live/codec.js`, 2026-12-02) and at most 1800 bytes (codec `LIMITS.world`; plain states
  stay at 512). It is relayed at once to everyone else in the room, or only to `to` when given, and never stored:
  `rooms.relayWorld()` broadcasts without touching the peer's stored state, so a late joiner's `welcome` carries the
  last plain state, and no `stateChanged` hook runs. A world message that fails the codec counts as malformed like
  any state. `FEATURES` gains `'world1'` (welcome, health, admin challenge). Tests: `test/world.test.js`.
- The codec copy is re-synced: the `fill` intent is gone (an honest browser never sent it); holds and shared state
  may come in parts (`pt`). Re-synced again (2026-12-02): only the description of `f` changed (it now marks the last
  message of a full snapshot, alone or with its last bodies); what the codec accepts is unchanged. mod_vrroom's
  browsers now send at most 20 world messages a second (2 a turn), under the `world` bucket's 30.
- Features `follow1`, `message1`, `moderate1`, `onetoone1` (the person menu; owner 2026-12-05, spec
  `SPEC-2026-12-05-person-menu-wire.md` in mod_vrroom's dev-docs): state keys `fl`, `nf`; addressed messages
  `{t: 'm', to, x, n}` relayed only to the frame's `to` when it equals the message's and is in the room, new `message`
  bucket (1/s, burst 3); teacher actions `{t: 'x', do, to?, sc?, at?, n}` broadcast only from a peer with the new join
  claim `moderate: true` (`jwt.js`; peer info `moderate: true`), new `moderate` bucket (2/s, burst 5),
  `Rooms.moderate()`: `mute`/`unmute` through LiveKit UpdateParticipant (`livekit_admin.js` `setCanPublish`,
  re-applied every `MUTE_REAPPLY_MS` = 10 s and on rejoin), `remove` closes with the new code 4412 `CLOSE.REMOVED`,
  leave reason `removed`, and refuses the peer in that room until it empties (refusal reason `removed`). A moderator
  is never removed; mute/unmute of a moderator needs the sender's claim `teachermute: true`; self-unmute by a
  moderator is allowed; anyone not in the room is refused (owner's revision, about 21:00 JST). `onetoone1` (one-to-one
  talk): addressed `{t: 'o', do, to, n}` like messages, new `onetoone` bucket (1/s, burst 3), state key `ot`; both
  dropped for a sender whose claim `onetoone` is false (missing: allowed). Its audio is the browsers' (LiveKit publisher
  subscription permissions). `group1`: state key `go` (group talk orb id, the exhibit id pattern), codec copy re-synced
  from mod_vrroom f6b2745; relayed as is, no claim, audio the browsers'. Tests: `test/moderate.test.js`,
  `test/livekit_admin.test.js`.
- Features `fly1` and `poke1`: the state keys `fm` ('fly' | 'noclip') and `pk` ({p, at, d, s, n, b}: target, hit point
  within ±3 m, unit push direction, sender time in ms, counter, bubble -1..9), from the re-synced codec copy
  (mod_vrroom `live/codec.js`, 2026-12-05). A state with a new `pk.n` also takes from a new `poke` bucket (4 per
  second, burst 4; `Session.lastPoke`), else it is dropped. `FEATURES` gains `'fly1'`, `'poke1'`. Tests:
  `test/fly.test.js`.
- The admin challenge answer gains `refused: {minutes: 60, total, reasons}`: the refusals of the last hour per reason
  (nonzero only), counted by `createRefusalLog().recent()` in `src/diagnostics.js` at every `report()`, including
  those the log suppresses, in per-minute counters kept for 60 minutes. Service-wide (all issuers), counts only.
  Agreed with vrroomruntime_companion (2026-12-05). Tests: `test/diagnostics.test.js`, `test/challenge.test.js`;
  the e2e script checks it after its two refused joins.
- `scripts/setup.sh`: one-command setup (asks or takes `--moodle`, `--ip`; `--compose`, `--no-voice`, `--start`,
  `--show`, `--yes`). Runs `gen-secrets.sh`, sets `VRROOM_SYNC_ISSUERS`, `VRROOM_SYNC_ORIGINS` (the issuers'
  origins), `LIVEKIT_NODE_IP` (or empties `LIVEKIT_API_URL` without voice), loads the Podman secrets, renders
  LiveKit's configuration and copies the Quadlet units; starts nothing without `--start`; prints secrets only with
  `--show`; copies an existing `.env` to `.env.backup-<date>-<time>` (mode 600) first. Test: `test/setup.test.js`
  (a throw-away copy with fake podman and systemctl).

### Changed

- Rate limits: a world message takes from a new `world` bucket (30 per second, burst 60) instead of the `state` bucket
  (4 per second, burst 8, unchanged); the bucket is chosen after decoding, so a state frame is now decoded before its
  bucket is taken. The all-frames bucket is raised from 40 per second (burst 80) to 80 per second (burst 160) so that
  poses (20/s) and world messages (30/s) fit together.
- The image's Node.js base is pinned to `node:22.23.5-alpine3.25` (`sync/Containerfile`; was the moving tag
  `node:22-alpine`), so that a rebuild gives the same base until it is moved up on purpose.
- LiveKit image `v1.13.9` → `v1.13.11` (patch releases) in `compose.yaml`, `.env.example` (`LIVEKIT_TAG`),
  `quadlet/vrroom-livekit.container` and README.md.

### Fixed

- Security: `ws` 8.22.0 → 8.23.1 (`sync/package.json`, `package-lock.json`): GHSA-37g9-w4hg-h9qr (high), memory
  exhaustion through unbounded automatic pong replies (ws 8.0.0 - 8.22.2), found by `npm audit` on 2026-12-05.
  Test: `test/dependencies.test.js` keeps the installed and declared versions at 8.23.1 or later.
- A world message relayed to the whole room skips any receiver with more than `SKIP_BUFFERED` (256 KB) unsent, as
  pose ticks do (`rooms.relayWorld()`). Before, the per-sender `world` bucket still let several senders fill a slow
  receiver's buffer to `MAX_BUFFERED` (4 MB), and it was closed with 4008; it now catches up with the scene's next
  full snapshot. Directed (`to`) world messages and plain states are not skipped. Test: `test/world.test.js`
  ("a receiver that has fallen behind skips world messages").

## [0.2.1] - 2026-11-29

### Added

- Feature `seats1`: the pose key `s` (seat number 1..400, `MAX_SEAT`) is relayed; `src/codec.js` copied from
  mod_vrroom's `live/codec.js` (2026-11-27). `FEATURES` is `['hands1', 'seats1']` (welcome, health, admin
  challenge). Tests: `test/seats.test.js`.
- Feature `slides1`: the state key `sl` ({s: screen slot name, p: page 1..1000, `MAX_PAGE`}) is relayed. Tests:
  `test/slides.test.js`.
- Feature `actors1`: the pose key `a` (the room's shared actors from the browser that drives them, at most
  `MAX_ACTORS` = 12, keys of 1-24 characters) is relayed; a pose too large for its limit drops actors from the end.
  Tests: `test/actors.test.js`.
- Feature `exhibit1`: the state key `ex` (at most 3 exhibit records; a record's `v` carries a simulation's start,
  accumulators and values, at most 12 numbers); a state too large drops its oldest records. Tests:
  `test/exhibit.test.js`.
- Feature `floor1`: the state keys `hd` (a raised hand) and `qa` (a presenter's floor and questions record).
- Feature `dance1`: the state key `dn` (`{m: move, s: start ms, n}`).
- Feature `goal1`: the state key `wg` (`{x, z}`, the floor point a person walks to).
- The join token's `present` claim (true only) is taken from a verified token, kept on the peer and sent with it in
  `welcome` and `join` (only when true); a takeover whose newer token differs announces the change. Tests:
  `test/jwt.test.js`, `test/rooms.test.js`.
- `src/codec.js` is kept identical to mod_vrroom's `live/codec.js` (header line 1 names the features).

## [0.2.0] - 2026-11-27

First tagged release (0.1.0 was the development version and was never released). Pairs with
`mod_vrroom` 0.2.0 and `vrroomruntime_companion` 0.2.0 (both version 2026112700); older plugin versions
keep working, and new keys are optional on both sides.

### Added

- `vrroom-sync`: room sync service for VR room companion live rooms (Node 22, one dependency
  `ws`), WebSocket protocol `vrroom-sync.1` on `/sync`, `/healthz`, the admin challenge
  `/v1/challenge`, HS256 room tokens verified with the shared secret, per-room capacity (default
  50), rate and size limits, optional removal from LiveKit when a person leaves, and an
  in-process extension point (hooks and `/v1/ext/` routes) reserved for the Hubs observer bot.
- `compose.yaml` for `podman compose` and `docker compose`: `vrroom-sync` (built from
  `sync/Containerfile`) and the LiveKit server image, both with host networking, a read-only root
  file system and all capabilities dropped.
- Rootless Podman Quadlet units `quadlet/vrroom-sync.container` and
  `quadlet/vrroom-livekit.container`, with the secrets as Podman secrets.
- `scripts/gen-secrets.sh` and `scripts/render-livekit-config.sh`.
- LiveKit configuration template (no external-IP discovery, TURN off, log level `warn`).
- nginx and Apache httpd reverse-proxy examples.
- Install guide (`README.md`), Podman first.
- `vrroom-sync` collaborative sculpting extension of protocol `vrroom-sync.1` for `mod_vrmakerspace`
  (`sync/README.md`): client frames `op` (shape-checked by `sync/src/sculptcodec.js`, at most 1024
  characters in a frame of at most 2048 bytes, 60 per second with a burst of 120, error
  `ratelimited` beyond) and `replay {from}`; server frames `ops` (live, to every peer that has
  replayed, the sender included; `r: 1` in a replay, frames of at most 512 KB), `replayed {seq}` and
  `gap {from, first}`; `welcome.sculpt {epoch, seq}` with a random 16-hex epoch per room instance;
  a per-room op ring of at most 50 000 operations and 16 MB, oldest dropped; replays paced by the
  session's buffered amount.
- `vrroom-sync` mesh operations for `mod_vrmakerspace`'s Model method: `sculptcodec.js` accepts the
  kinds `msel mprim mxf mext minset mbevel mloop mmerge mdel mfill mflip mmirror mbake` and the keys
  `md`, `sm` (strings), `ids`, `e` (safe non-negative integers; `e` exactly two), `n` (integer) and
  `sc` (three numbers). A relay without this drops those ops as malformed frames, 20 in a row closing
  the session with 4000, so update it before people model in group work.
- Pose key `g` (`hands1`, `sync/src/codec.js`, the same text as `moodle-mod_vrroom`'s
  `live/codec.js`): `[lg, la, rg, ra]`, gesture codes 0 open, 1 point, 2 grip, 3 pinch (other values
  read as 0), trigger amounts 0..1 with 2 decimals; kept only for `vr`/`mr`/`ar` poses with a hand,
  and a malformed `g` is left out without making the pose invalid. `features: ["hands1"]` in welcome
  and in the `/v1/challenge` answer.
- Diagnostics: `join_refused` warnings with a `reason` and a `suppressed` count (at most one line per
  reason a minute), `session_protocol` when 20 malformed frames close a session, `livekit_status` when
  the LiveKit probe (`ListRooms`, once a minute) changes. `/healthz` adds `status` (`ok` or `degraded`),
  `version`, `features`, `livekit` and `uptime`; the challenge answer adds `features` and `status`
  (with the number of rooms and people).
- Pre-flight keys in the `/v1/challenge` answer: `origin` (`allowed` or `refused`: the issuer's origin
  against `VRROOM_SYNC_ORIGINS`) and `limits` (`{peers, rooms}`). `/healthz` answers CORS (GET and
  OPTIONS) for allowed origins only, with `Vary: Origin` and no credentials.
- `sync/tools/e2e-local.mjs`: a local end-to-end run of the service process with two simulated clients.

### Changed

- Version 0.2.0 in `sync/package.json`, `/healthz`, `welcome` and the challenge answer (`version`), the
  image label and the image tag `localhost/vrroom-sync:0.2.0` (`compose.yaml`, Quadlet unit, README).
- `VRROOM_SYNC_GRACE_SECONDS` defaults to 30 (was 10).
- A close with 4000 now carries the reason text `protocol`.

### Fixed

- `vrroom-sync` passes on the camera flag (`cam`) of VR room state messages: its copy of the VR room
  codec (`sync/src/codec.js`) is in step with `moodle-mod_vrroom` again.
