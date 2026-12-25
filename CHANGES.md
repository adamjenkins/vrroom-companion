# Changes

## 0.2.5 (2026-12-26)

**Security update for every running stack: please install it soon.** This note says what to do and what changes. How the
faults could be used is left out, so that sites have time to update.

**What to do on a running installation**

1. Update this stack and the Moodle plugin vrroomruntime_companion (0.2.7) in either order: old and new versions work
   together, voice included. Take the stack first if you cannot do both at once, since most of the fixes are in it.
2. Get the new version and rebuild the `vrroom-sync` image.
3. **Change LiveKit's version yourself.** With compose, set `LIVEKIT_TAG=v1.14.1` in your `.env`: the file is yours, so an
   update leaves the old version in it, and the old voice server would go on running. With Quadlet, copy both unit files again
   (`cp quadlet/*.container ~/.config/containers/systemd/`), then `systemctl --user daemon-reload`.
4. Restart both services (compose: `podman compose up -d --build`, or `docker compose up -d --build`; Quadlet:
   `systemctl --user restart vrroom-sync vrroom-livekit`). People in a live room are connected again by themselves.
5. Check: `podman ps` (or `docker ps`) shows `livekit-server:v1.14.1`, and `/healthz` says `"livekit":"ok"`. This can take a
   minute after the start.
6. If you have voice, `LIVEKIT_API_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` must be set, as `scripts/setup.sh` and
   `.env.example` do. The voice fixes need them; `/healthz` says `off` or `incomplete` when they are missing.
7. With your own nginx configuration, take over the new limits for `/sync` from `proxy/nginx.conf.example`. For Apache, see the
   note in `proxy/apache.conf.example`.
8. If Moodle sites with different administrators share this stack, give each a stack of its own with new secrets (README,
   "Several Moodle sites").

**What changes**

- **LiveKit 1.14.1** (was 1.13.11), with LiveKit's own security fixes.
- **The WebSocket library ws 8.23.4** (was 8.23.1), with the fixes for GHSA-rx28-c24h-x234 and GHSA-25qv-j4h4-x525, and
  **Node.js 22.24.0** as the base of the image (was 22.23.5).
- **The voice channel is kept to the people in the live room.** This closes the gap named under 0.2.4.
- **A teacher's mute takes hold faster in the voice channel.** Known limit: up to about a second can still be heard.
- **Changed rights arrive during a lesson.** Who may moderate or present, and the activity's settings for muting teachers and
  one-to-one talk, follow Moodle at the next renewal of a person's token, within five minutes.
- **The connection test has a limit of its own for each Moodle site** (10 a minute).
- **Steadier under load.** New limits on waiting connections and on what waits to be sent, and memory limits for the two
  services (1 GB for vrroom-sync, 2 GB for LiveKit).
- `scripts/setup.sh` warns when it is given more than one site.

## 0.2.4 (2026-12-24)

For VR Makerspace with its molecule builder (image `localhost/vrroom-sync:0.2.4`). VR room and vrroomruntime_companion
need nothing new from it: rooms on 0.2.3 go on working.

- **Molecules in VR Makerspace, passed on.** The relay now passes on the four new kinds of change the makerspace's
  molecule builder sends (adding an atom, setting a bond, deleting, adding hydrogens), so people building a molecule
  together through the companion see each other's work. An older relay drops them; two people working from browser to
  browser, without the companion, do not need this.
- **The same limits as for other changes.** A molecule change is at most 1024 characters, only its known fields are
  passed on, and it counts towards the same 60 changes a second for each person.
- **A teacher's removal is repeated in the voice room.** While someone a teacher removed is kept out of a room, the relay
  repeats their removal from its voice channel every 10 seconds (with the LiveKit admin settings). Known gap: the voice
  channel is not yet compared with the list of people in the room, so a removal is not yet complete there.
- **A check that the list of changes is current.** `test/sculptcodec.test.js` compares the relay's list with VR
  Makerspace's own, as the check of VR room's messages does (`sync/README.md`).

Rebuild the image (`podman build -t localhost/vrroom-sync:0.2.4 sync`) and restart the service.

## 0.2.3 (2026-12-15)

For mod_vrroom 0.2.8 and vrroomruntime_companion 0.2.5 (image `localhost/vrroom-sync:0.2.3`). Works with older
plugins as before: the two new features are asked for per session, so a plugin of 0.2.4 or older still connects and
sees the same 16 features. No GitHub issues or pull requests since 0.2.2, so no reporters to credit.

- **Presence receipts** (feature `present1`). Moodle never sees the relay's connections, so the relay now vouches for
  them. When a browser's join token asks for it, each student in a room gets a receipt about a second after joining
  and then every 30 seconds while connected: a short-lived token signed with the shared secret, saying that this
  person is in this room now. The browser hands it to Moodle, which checks it and records the student's presence in
  their attempt. Receipts are not logged. Needs vrroomruntime_companion 0.2.5.
- **House rules' let-throughs in companion rooms** (feature `rule1`). A student at a house rule's role-play place can
  let someone past the rule's zone, as in a built-in live room. The relay passes the let-through on only from a
  session that asked for it, only to the one person it names and only in the sender's room, and never keeps it.
- **New things browsers share, passed on.** The relay's copy of VR room's message checker is taken again, so it no
  longer drops these: the point a desktop or phone person shows with the pointer, a teacher previewing who is ready to
  drive the room, the role someone holds, the piece someone helps to carry, and facing the way one walks. Exhibit
  simulations may carry up to 16 numbers.
- **A check that the copy is current.** `test/protocol.test.js` compares the relay's copy with VR room's original (from
  `VRROOM_CODEC_ORIGINAL` or a checkout next to this one) and names the fields the copy is missing. With
  `VRROOM_CODEC_REQUIRED=1` it fails when no original is found; run it before each push (`sync/README.md`).

Rebuild the image (`podman build -t localhost/vrroom-sync:0.2.3 sync`) and restart the service.

## 0.2.2 (2026-12-06)

For mod_vrroom 0.2.6 (image `localhost/vrroom-sync:0.2.2`). No GitHub issues or pull requests since 0.2.1, so no reporters to credit.

- **Shared worlds in live rooms.** `vrroom-sync` passes on world messages (feature `world1`): the things people pick
  up, throw and put down, who holds what, switches and doors, and the room's characters, sent by the browser that
  runs the scene up to about 20 times a second. They are passed on to everyone else in the room at once but not kept,
  so someone who arrives later gets each person's last ordinary state and then the world from the browser running
  it. With an older relay, browsers send no world messages: each visitor's room works on its own and says it is not
  shared. Update the relay to share worlds.
- **Security: the WebSocket library is updated** (ws 8.22.0 → 8.23.1). The older one could be made to use up the
  server's memory by a client that sends pings and never reads the replies (advisory GHSA-37g9-w4hg-h9qr, high).
  Rebuild the image.
- **The person menu in live rooms.** `vrroom-sync` passes on who follows whom (feature `follow1`), messages from
  one person to another (feature `message1`: to that person only, at most one a second, never kept or logged), and
  a teacher's actions (feature `moderate1`: bring everyone, follow me, mute, remove), only from people Moodle lets
  moderate. The relay makes mute and remove stick: a muted person's voice is stopped on the voice server (when the
  companion has the LiveKit admin settings) until a teacher unmutes them, and a removed person cannot come back into
  that live room until everyone has left it. Teachers never remove each other, and mute each other only when the
  activity allows it; a muted teacher can unmute themselves. One-to-one talk between two people (feature
  `onetoone1`): invitations are passed on to the person invited only, and turned off with the activity's setting. Group talk orbs (feature `group1`): which orb each person
  is in is passed on to the room. Needs mod_vrroom
  and vrroomruntime_companion with the same features.
- **Flying and poking seen by others.** `vrroom-sync` passes on how someone flies (on the ground, flying, or flying
  through walls; feature `fly1`) and the last poke they gave (who, where, which way; feature `poke1`), so others
  see it. A new poke is passed on at most 4 times a second per person. Needs mod_vrroom with the same features.
- **A slow link misses world messages instead of being dropped.** Someone whose connection has fallen behind (more
  than 256 KB waiting) is skipped for world messages, as for poses, and catches up with the next full snapshot, so
  a busy shared world no longer closes their connection as too slow.
- **The same image on every rebuild.** The image is built on one fixed Node.js release (22.23.5 on Alpine 3.25)
  instead of whatever `node:22-alpine` was that day.
- **Refused connections of the last hour, for Moodle.** Moodle's connection test is told how many connections the
  companion turned away in the last hour, and why (wrong secret, site not allowed, clocks, full room and so on), so
  the admin page and the teachers' check can say so without anyone reading the server log. Counts only, for all the
  sites that share the companion; they start again from zero when it restarts. Needs vrroomruntime_companion with
  the matching display.
- **Set up with one command.** `scripts/setup.sh` asks Moodle's address and this host's IP address, then writes the
  settings and secrets, prepares the voice server and installs the services; `--start` also starts them. It
  prints what to enter in Moodle, and backs up an existing `.env` before changing it.
- **LiveKit 1.13.11.** The voice server image moves from v1.13.9 to v1.13.11 (two patch releases). If your `.env`
  sets `LIVEKIT_TAG`, change it too. Voice has not yet been tried end to end with a browser.

## 0.2.1 (2026-11-29)

For mod_vrroom 0.2.1 and vrroomruntime_companion 0.2.1 (image `localhost/vrroom-sync:0.2.1`). Not yet tried with
more than a few people in a room.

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
