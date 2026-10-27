# Changelog

All notable changes to this stack are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- `vrroom-sync` 0.1.0: room sync service for VR room companion live rooms (Node 22, one dependency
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
- `vrroom-sync` collaborative sculpting extension of protocol `vrroom-sync.1` for `mod_vrsculpt`
  (`sync/README.md`): client frames `op` (shape-checked by `sync/src/sculptcodec.js`, at most 1024
  characters in a frame of at most 2048 bytes, 60 per second with a burst of 120, error
  `ratelimited` beyond) and `replay {from}`; server frames `ops` (live, to every peer that has
  replayed, the sender included; `r: 1` in a replay, frames of at most 512 KB), `replayed {seq}` and
  `gap {from, first}`; `welcome.sculpt {epoch, seq}` with a random 16-hex epoch per room instance;
  a per-room op ring of at most 50 000 operations and 16 MB, oldest dropped; replays paced by the
  session's buffered amount.

### Fixed

- `vrroom-sync` passes on the camera flag (`cam`) of VR room state messages: its copy of the VR room
  codec (`sync/src/codec.js`) is in step with `moodle-mod_vrroom` again.
