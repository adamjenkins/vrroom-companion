# Changes

## Unreleased

- **More shared actors.** A pose may carry up to 12 shared actors (was 8): the room's cats and the people who walk
  between points. A pose too large for its limit drops actors from the end instead of being refused.
- **Walk goals in live rooms.** `vrroom-sync` passes on the floor point someone is walking to (the state key `wg`,
  feature `goal1`), so two people stepping up to an exhibit at once are sent to different standing places.
- **Who may present, from Moodle.** A join token may carry `present: true` (Moodle signs it for people with the
  "Present in live rooms" capability). `vrroom-sync` passes it on with that person in `welcome` and `join`, and
  announces a change when a newer token for the same person differs. Browsers take a floor, a questions switch,
  slides and exhibits only from such people. Anything but `true`, or no claim (older tokens), means not a presenter.
- **Dancing in live rooms.** `vrroom-sync` passes on the move someone is dancing (the state key `dn`, feature `dance1`:
  the move's name, when it started and a counter), so everyone sees the same moment of it.
- **Raised hands in live rooms.** `vrroom-sync` passes on a raised hand (`hd`) and a presenter's floor and questions
  record (`qa`, feature `floor1`). Browsers take a floor or a "questions closed" only from a presenter (see "Who may
  present, from Moodle").
- **Exhibits in live rooms.** `vrroom-sync` passes on the state of the exhibits a presenter changes (the state key `ex`,
  feature `exhibit1`: their time, layers, the part pointed at, the cutting plane, how far apart and what is seen
  through), so everyone sees the same moment of the same
  exhibit, also people who join later. A server without this update leaves them out: then each person's exhibit runs
  on its own. Update the server to share exhibits in companion mode.
- **Shared cats in live rooms.** `vrroom-sync` passes on the room's shared actors that one browser drives (the pose
  key `a`, feature `actors1`), so everyone sees the same cats. A server without this update leaves them out: then
  each person's browser runs its own cats, which are not in the same places for everyone. Update the server to share
  them in companion mode.
- **Seats in live rooms.** `vrroom-sync` passes on the seat a person sits on (the pose key `s`, feature
  `seats1`), so the others see them seated. A server without this update leaves the seat out: people
  then see a seated person standing at the seat. Update the server to have seats in companion mode.
- **Slides in live rooms.** `vrroom-sync` passes on the slide a presenter shows on a room's screen (the state
  key `sl`, feature `slides1`). A server without this update leaves it out: everyone pages on their own.

## 0.2.0 (2026-11-27)

This is the first tagged release of the VR room companion stack. The number 0.1.0 was used only during
development and was never released.

**Works with:**
- the VR room activity (`mod_vrroom`) 0.2.0, version 2026112700;
- the *Companion service* run mode (`vrroomruntime_companion`) 0.2.0, version 2026112700.

Older versions of both plugins keep working with this server, and a 0.2.0 plugin works with an older
server. Neither side requires the new features: when one side lacks one, it is left out (no hand
gestures, or "unknown" in the pre-flight).

**What it does:**
- **Large live rooms.** This is the container stack behind the *Companion service* run mode. It runs
  live rooms of up to 50 people (100 at most), with positions and states passed on by `vrroom-sync`
  (Node 22) and voice by a LiveKit server.
- **No personal data kept.** The stack stores nothing, grades nothing and logs no names or ids. It
  accepts only short-lived room tokens that the Moodle site signs with the shared secret.
- **How it runs.**
  - Under rootless Podman (Quadlet units or `podman compose`) or Docker (`docker compose`).
  - Scripts generate the secrets and the LiveKit configuration.
  - Reverse-proxy examples are included for nginx and Apache httpd.

**New in this release:**
- **Hands that point and grab.** Others see what a headset user's hands are doing: open, pointing,
  gripping or pinching, and how far the trigger is pressed.
- **Group making in VR Makerspace.** Sculpting and polygon modelling done together stay the same for
  everyone. People who join late or reconnect catch up.
- **Short drop-outs stay quiet.** A person whose connection drops stays in the room for 30 seconds before
  the others are told they left. Taking a headset off for a moment no longer shows as leaving.
- **Diagnosis.**
  - Every refused connection is written to the log with its reason: wrong secret, site not allowed,
    wrong web address, clocks differ, room full.
  - The server checks once a minute that voice is working.
- **Live-room pre-flight.** The activity can say plainly before class whether live rooms will work, and
  if not, why. Moodle's connection test learns:
  - whether the companion accepts this site's address;
  - how big a room can be;
  - whether voice works.

  Moodle pages can also check from the student's own browser that the companion can be reached.
- **Webcams.** The camera on/off state of live rooms is passed on correctly.
- **Local test run.** `sync/tools/e2e-local.mjs` runs the real server with two simulated people. It
  needs neither Moodle nor voice.

**Before you upgrade:**
- Rebuild the `vrroom-sync` image as `localhost/vrroom-sync:0.2.0`, then restart. The install guide
  shows how.
- No settings have to change. `VRROOM_SYNC_ORIGINS` now also decides which Moodle sites may read
  `/healthz` from a browser.
