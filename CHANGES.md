# Changes

## Unreleased

Security fixes, for every running stack. Works with vrroomruntime_companion 0.2.6 and older as before.

**What a running installation must change:** rebuild the `vrroom-sync` image and take the new LiveKit image.
With compose, set `LIVEKIT_TAG=v1.14.1` in your `.env`: it still names the old version. With Quadlet, copy
both unit files again (`quadlet/*.container`), run `systemctl --user daemon-reload` and restart both services. With your own
nginx configuration, take over the new limits for `/sync` from `proxy/nginx.conf.example`.

- **Security: the WebSocket library is updated** (ws 8.23.1 → 8.23.4). A client could make the service use up the
  server's memory, or keep it busy, with one message sent in thousands of pieces (advisories GHSA-rx28-c24h-x234 and
  GHSA-25qv-j4h4-x525, high). A message may now have at most 16 pieces.
- **Security: LiveKit 1.14.1** (was 1.13.11). LiveKit's release 1.14.0 fixes ways in which a person in a voice room could
  crash the voice server or appear under another identity, and advises everybody on 1.13.11 or older to upgrade.
- **The voice channel follows the room.** The relay compares each voice channel with the people in the room about every 2
  seconds and removes whoever is not in the room, so nobody can listen unseen or stay in voice after losing access. This
  closes the gap named under 0.2.4. It needs the LiveKit admin settings (`LIVEKIT_API_URL`, key and secret).
- **A mute holds when somebody connects to voice again.** It was applied again every 10 seconds; now a muted person who
  connects anew is stopped within about a second. That second can still be heard.
- **A teacher who loses the right to moderate or present loses it in the room too,** at the next renewal of their token
  (within five minutes), and a change of the activity's settings for muting teachers and one-to-one talk arrives the same way.
- **Strangers can no longer spoil the connection test.** Only tests signed by one of your Moodle sites count towards the limit
  of 10 a minute, and each site has its own limit.
- **Idle connections no longer keep people out.** When too many connections have not said who they are, the oldest is
  cut instead of the newcomer being refused. The nginx example limits connections per address.
- **Memory.** Somebody alone in a room who does not read what the relay sends is disconnected at 4 MB, as in fuller rooms, and
  the services have a memory limit (1 GB for vrroom-sync, 2 GB for LiveKit).
- **Several Moodle sites on one stack: only with the same administrators.** They share the secrets, so an administrator of
  one can sign for the others. The README says so, and `scripts/setup.sh` warns when it is given more than one site.
- **Node.js 22.24.0** as the base of the image (was 22.23.5).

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
