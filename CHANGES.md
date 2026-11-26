# Changes

## Unreleased

- First version (VR room Phase 4): the container stack behind the *Companion service* run mode of
  the VR room activity (`vrroomruntime_companion`). Live rooms of up to 50 people, with positions and
  states relayed by `vrroom-sync` 0.1.0 (Node 22, WebSocket protocol `vrroom-sync.1`) and voice by a
  LiveKit server. The stack stores nothing, grades nothing and logs no personal data; it accepts
  only short-lived room tokens signed by the Moodle site with the shared secret.
- Runs under rootless Podman (Quadlet units or `podman compose`) or Docker (`docker compose`).
- Scripts to generate the secrets (`scripts/gen-secrets.sh`, optionally as Podman secrets) and to
  render the LiveKit configuration (`scripts/render-livekit-config.sh`).
- Reverse-proxy examples for nginx and Apache httpd (TLS and WebSocket).
- An extension point in `vrroom-sync` for the Hubs observer bot of a later phase (not used yet).
- `vrroom-sync` relays the camera flag (`cam`) of VR room's state messages again: its copy of the
  VR room codec had not been updated since webcams were added to live rooms.
- Collaborative sculpting (`mod_vrmakerspace` group work): `vrroom-sync` also orders the sculpting
  operations of a room. Each operation gets a sequence number and goes to everyone in the room;
  people who join late or reconnect catch up from the last 50 000 operations (at most 16 MB) kept in
  memory while the room is in use. Backwards compatible with VR room clients
  (`sync/README.md`).
- `vrroom-sync` relays the `hz` op of `mod_vrmakerspace`, with which someone joining from a saved state has the room restart
  its undo records, so every copy of a piece stays the same.
- Collaborative polygon modelling (`mod_vrmakerspace`): `vrroom-sync` also relays the mesh operations
  of the Model method: selecting, adding shapes, moving, extruding, insetting, bevelling, loop cuts,
  merging, deleting, filling, flipping, mirroring and turning a mesh into clay. An older relay drops
  these operations, so update it before people model in group work.
- Hands that point and grab: `vrroom-sync` passes on what each hand of a headset user is doing (open,
  pointing, gripping or pinching, and how far the trigger is pressed), so the others see it. It tells
  browsers and Moodle's connection test that it can (feature `hands1`). Older browsers and older relays
  keep working: they simply leave the gestures out.
- A person whose connection dropped now stays in the room for 30 seconds (was 10) before the others are
  told they left, so taking a headset off for a moment no longer shows as leaving and joining again.
- Easier diagnosis: every refused connection is logged with its reason (wrong secret, site not allowed,
  wrong origin, clock, full room and so on), a browser closed for unreadable messages is logged too, and
  `/healthz` and Moodle's connection test now say whether voice (LiveKit) answers and accepts the key.
- Live-room pre-flight: Moodle's connection test learns whether the companion accepts this site's
  address and how big a room can be, and Moodle pages can check from the student's own browser that the
  companion can be reached, so the activity can say plainly whether live rooms will work and why not.
- A local end-to-end run (`sync/tools/e2e-local.mjs`) of the real service with two simulated people.
