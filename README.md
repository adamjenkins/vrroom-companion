# vrroom-companion

The container stack behind the **Companion service** run mode of the VR room activity for Moodle
(`mod_vrroom` with the sub-plugin `vrroomruntime_companion`). It makes live rooms of up to 50 people
possible, with voice, and keeps participants' IP addresses away from each other.

Two services:

- **vrroom-sync** (this repository, `sync/`): a small Node.js WebSocket service. Browsers in a live
  room send it their position and state; it passes them on to the others in the same room.
- **LiveKit** (the Apache-2.0 [LiveKit server](https://github.com/livekit/livekit), pulled as an
  image): relays the voices of the people in a room.

The stack is deliberately thin:

- It **stores nothing** (no database, no files, no volumes) and **grades nothing**. Rooms exist in
  memory while people are in them. Attempts, xAPI statements and grades still go from the browser
  to Moodle, as in the other run modes.
- It accepts a browser only with a **room token signed by the Moodle site** with the shared secret.
  Tokens live five minutes and are renewed through Moodle, which re-checks access each time, so a
  person who loses access (attempt finished, removed from the group, live mode off) is out within
  about five minutes, and one who only loses the right to moderate or present loses it at the next
  renewal. With the LiveKit admin settings the voice channel is kept to the people in the room; without
  them (`LIVEKIT_API_URL` empty) it is not, so keep them set. Tokens carry a pseudonymous id and the name shown in
  the room, never the Moodle user id.
- `vrroom-sync` logs counts and codes only: no names, ids, IP addresses, tokens or message contents.
- A later phase adds a Hubs observer bot to `vrroom-sync` through its extension point
  (`sync/extensions/README.md`); nothing uses it yet.

```
Browser ──wss──► reverse proxy (TLS) ──► vrroom-sync 127.0.0.1:8090 ──(optional)──► LiveKit API
   │   └─wss──► reverse proxy (TLS) ──► LiveKit   127.0.0.1:7880
   └── voice: UDP 50000-50199 (or TCP 7881) ──────► LiveKit (directly, no proxy)
Moodle ── admin connection test ──► /healthz, /v1/challenge, LiveKit
```

## Contents

- [Requirements](#requirements)
- [Ports and firewall](#ports-and-firewall)
- [Quick setup](#quick-setup)
- [Install with rootless Podman and Quadlet](#install-with-rootless-podman-and-quadlet)
- [Install with podman compose](#install-with-podman-compose)
- [Install with Docker](#install-with-docker)
- [Reverse proxy](#reverse-proxy)
- [Configure Moodle](#configure-moodle)
- [Several Moodle sites](#several-moodle-sites)
- [Settings reference](#settings-reference)
- [Voice and TURN](#voice-and-turn)
- [Testing without TLS](#testing-without-tls)
- [Upgrading](#upgrading)
- [Troubleshooting](#troubleshooting)
- [Privacy](#privacy)
- [Licences](#licences)

## Requirements

- A Linux host (the Moodle server itself or another machine) with one of:
  - **Podman 4.6 or later** (recommended, rootless), with a compose provider (`podman-compose`
    or `docker-compose`) if you use `podman compose` instead of the Quadlet units;
  - Docker Engine with the compose plugin.
- Two DNS names pointing at the host, for example `companion.example.org` and
  `livekit.example.org`, with **browser-trusted TLS certificates** on the site's reverse proxy
  (nginx or Apache). Browsers allow the microphone only on secure pages, and a secure page may
  only open secure WebSockets.
- The firewall ports below.
- About 256 MB of memory for `vrroom-sync` and 512 MB or more for LiveKit at 50 people (estimate).
- The Moodle plugins `mod_vrroom` (with `vrroomruntime_builtin`) and `vrroomruntime_companion`.

Rootless Podman cannot bind ports below 1024, so neither service listens on 443: the site's
existing reverse proxy terminates TLS and forwards to them. Both containers use **host
networking**: LiveKit needs it for its UDP range, and with it `vrroom-sync` reaches LiveKit's API at
`127.0.0.1:7880` the same way under Podman and Docker.

## Ports and firewall

| Port | Service | Open to the internet? |
|---|---|---|
| 443/tcp | your reverse proxy (both names) | yes |
| 8090/tcp | vrroom-sync (listens on 127.0.0.1 only) | no |
| 7880/tcp | LiveKit signalling (listens on all interfaces) | **no**: block it, the proxy forwards to it |
| 7881/tcp | LiveKit ICE over TCP (voice for networks that block UDP) | yes |
| 50000–50199/udp | LiveKit voice (`LIVEKIT_UDP_START`–`LIVEKIT_UDP_END`) | yes |
| 3478/udp, 5349/tcp | optional embedded TURN (off by default) | only if you enable TURN |

Example with `ufw`:

```sh
sudo ufw allow 7881/tcp
sudo ufw allow 50000:50199/udp
sudo ufw deny 7880/tcp
```

Example with `firewalld`:

```sh
sudo firewall-cmd --permanent --add-port=7881/tcp --add-port=50000-50199/udp
sudo firewall-cmd --reload
```

If the host is behind NAT, forward 7881/tcp and the UDP range to it, and set `LIVEKIT_NODE_IP` to
the **public** address.

## Quick setup

One command does the steps of the next sections up to starting the services:

```sh
git clone <this repository> vrroom-companion
cd vrroom-companion
scripts/setup.sh            # asks Moodle's address and this host's IP address
scripts/setup.sh --start    # the same, then builds the image and starts the services
```

It writes `.env` with fresh secrets and your answers (`VRROOM_SYNC_ISSUERS`, `VRROOM_SYNC_ORIGINS` from the same
addresses, `LIVEKIT_NODE_IP`), loads the secrets into Podman, renders LiveKit's configuration and installs the
Quadlet units, then prints the firewall ports, the reverse proxy to set up and what to enter in Moodle. Options:

| Option | Meaning |
|---|---|
| `--moodle URL[,URL]` | Moodle's address (`wwwroot`), several comma-separated ([only with the same administrators](#several-moodle-sites)); asked when not given |
| `--ip ADDRESS` | The IP address browsers use to reach this host (behind NAT: the public one); asked when not given, this host's own address offered |
| `--compose` | Set up for `podman compose` instead of the Quadlet units |
| `--no-voice` | Rooms without voice: LiveKit is not set up or started |
| `--start` | Also build the image and start the services; without it nothing is started |
| `--show` | Print the secrets to copy into Moodle; off by default |
| `--yes` | Ask nothing: anything missing is an error (for scripts) |

Run it again at any time: the secrets already in `.env` are kept and only the given values change. **Before it
changes an existing `.env` it copies it to `.env.backup-<date>-<time>`** (mode 600, git-ignored), so a value edited
by hand is never lost. It contacts no network service unless `--start` builds and pulls the images. With Docker,
use the steps of [Install with Docker](#install-with-docker).

## Install with rootless Podman and Quadlet

Run everything as the ordinary user that will own the services (not root).

1. Get the stack:

   ```sh
   git clone <this repository> vrroom-companion
   cd vrroom-companion
   ```

2. Create `.env` with fresh secrets:

   ```sh
   scripts/gen-secrets.sh
   ```

3. Edit `.env`:
   - `VRROOM_SYNC_ISSUERS`: your Moodle `wwwroot` exactly as in Moodle's `config.php`, without a
     trailing slash (several sites: comma-separated, see [Several Moodle sites](#several-moodle-sites));
   - `LIVEKIT_NODE_IP`: the IP address browsers use to reach this host.

4. Load the secrets into Podman and write the non-secret settings to
   `~/.config/vrroom-companion/vrroom-sync.env`:

   ```sh
   scripts/gen-secrets.sh --podman-secrets
   ```

   (It reuses the values in `.env`; it generates nothing new. Run it again after every change to
   `.env`.)

5. Render LiveKit's configuration to `~/.config/vrroom-companion/livekit.yaml`:

   ```sh
   scripts/render-livekit-config.sh --quadlet
   ```

6. Build the `vrroom-sync` image and pull LiveKit:

   ```sh
   podman build -t localhost/vrroom-sync:0.2.4 sync
   podman pull docker.io/livekit/livekit-server:v1.14.1
   ```

7. Install the units and start them:

   ```sh
   mkdir -p ~/.config/containers/systemd
   cp quadlet/vrroom-sync.container quadlet/vrroom-livekit.container ~/.config/containers/systemd/
   systemctl --user daemon-reload
   systemctl --user start vrroom-sync vrroom-livekit
   ```

8. Keep them running after you log out and start them at boot:

   ```sh
   loginctl enable-linger "$USER"
   ```

   (Quadlet units are started at boot through their `[Install]` section; `systemctl --user enable`
   is not needed and does not work for generated units.)

9. Check:

   ```sh
   systemctl --user status vrroom-sync vrroom-livekit
   journalctl --user -u vrroom-sync -u vrroom-livekit --since -10min
   curl -s http://127.0.0.1:8090/healthz      # {"status":"ok","service":"vrroom-sync","protocol":1,...}
   ```

Then set up the [reverse proxy](#reverse-proxy) and [Moodle](#configure-moodle).

## Install with podman compose

```sh
git clone <this repository> vrroom-companion
cd vrroom-companion
scripts/gen-secrets.sh
# edit .env: VRROOM_SYNC_ISSUERS and LIVEKIT_NODE_IP
scripts/render-livekit-config.sh
podman compose up -d --build
podman compose ps
podman compose logs vrroom-sync
```

`podman compose` hands the file to an external provider (`podman-compose` or `docker-compose`);
both read `compose.yaml` and `.env` from this directory. To start the stack at boot with this
method, use the Quadlet units instead (or your provider's own systemd integration).

## Install with Docker

```sh
git clone <this repository> vrroom-companion
cd vrroom-companion
scripts/gen-secrets.sh
# edit .env: VRROOM_SYNC_ISSUERS and LIVEKIT_NODE_IP
scripts/render-livekit-config.sh
sudo chown root:root livekit/livekit.yaml   # rootful Docker only, see below
docker compose up -d --build
docker compose ps
docker compose logs vrroom-sync
```

- `restart: unless-stopped` brings the services back after a reboot when the Docker service starts.
- The `:Z` volume option (an SELinux relabel for Podman) is accepted by Docker and has no effect
  on hosts without SELinux.
- `livekit/livekit.yaml` holds the LiveKit API secret and is created with mode 600 for your user.
  The containers run with **all capabilities dropped**, so under **rootful** Docker the container's
  root user cannot read a file owned by someone else: give the file to root as shown (after every
  render). Rootless Podman and rootless Docker need no change, because the container's root is
  your own user there.

## Reverse proxy

Examples: [`proxy/nginx.conf.example`](proxy/nginx.conf.example) and
[`proxy/apache.conf.example`](proxy/apache.conf.example).

- `companion.example.org`: `/sync` (WebSocket upgrade) → `http://127.0.0.1:8090`; `/healthz` and
  `/v1/` → the same; everything else 404.
- `livekit.example.org`: everything (WebSocket upgrade) → `http://127.0.0.1:7880`, with a long read
  timeout.
- Apache needs httpd 2.4.47 or later for `upgrade=websocket` (the example shows the older
  `mod_proxy_wstunnel` form too).
- Voice (UDP and 7881/tcp) does not pass through the proxy.
- The nginx example limits the connections of each client address on `/sync`; for Apache the example names a module that
  can. Without such a limit one machine that opens connections fast enough can still keep others from joining.
- vrroom-sync answers only the exact paths `/sync`, `/healthz` and `/v1/…`. If you publish it under a
  path prefix (Moodle's companion address `https://example.org/vrroom` means browsers open
  `wss://example.org/vrroom/sync` and Moodle calls `https://example.org/vrroom/healthz`), the proxy must
  strip the prefix before passing the request on (nginx: `location /vrroom/ { proxy_pass
  http://127.0.0.1:8090/; … }`; Apache: `ProxyPass "/vrroom/sync" "http://127.0.0.1:8090/sync"
  upgrade=websocket` and the same for the other two paths).

## Configure Moodle

In *Site administration > Plugins > Activity modules > VR room > Companion service*:

| Setting | Name | Value |
|---|---|---|
| Companion address | `url` | `https://companion.example.org` (browsers connect to `wss://companion.example.org/sync`) |
| Address used by this server (optional) | `serverurl` | only if Moodle reaches the stack by another address, for example `http://127.0.0.1:8090` when Moodle runs on the same host |
| Shared secret | `secret` | `VRROOM_SYNC_SECRET` from `.env` |
| Maximum people per room | `maxusers` | 2–50 (default 50; also capped by `VRROOM_SYNC_MAX_ROOM_PEERS`) |
| LiveKit address | `livekiturl` | `wss://livekit.example.org` |
| LiveKit API key | `livekitkey` | `LIVEKIT_API_KEY` from `.env` |
| LiveKit API secret | `livekitsecret` | `LIVEKIT_API_SECRET` from `.env` |

Leave the three LiveKit settings empty for live rooms without voice. Print the secrets with
`scripts/gen-secrets.sh --show`, or read them from `.env` (mode 600).

Save, then open **Test the companion connection** (linked from the settings page). Moodle checks
that the companion answers, that it **knows the same shared secret** (Moodle sends a signed
challenge and the service answers with an HMAC; the secret itself is never sent, and another
server at that address fails this check), that LiveKit answers and that it accepts the API key.
*Check from this browser* then opens a WebSocket from your own browser.

Teachers choose the run mode *Companion service* in the activity settings, switch *Live mode* on
and choose the room size.

## Several Moodle sites

Only Moodle sites with the **same administrators** may share one stack. All sites of a stack use the same shared
secret and LiveKit key, and Moodle shows them to its site administrators. Whoever knows them can sign a token in the
name of any of the sites: enter its live rooms as a teacher, under any name, and manage their voice channels. Give every
other site a stack of its own, with its own secrets, ports and addresses.

## Settings reference

`.env` (compose) or `~/.config/vrroom-companion/vrroom-sync.env` plus Podman secrets (Quadlet):

| Variable | Default | Meaning |
|---|---|---|
| `VRROOM_SYNC_SECRET` | (required) | Shared secret with Moodle, at least 32 characters, no spaces. |
| `VRROOM_SYNC_ISSUERS` | (required) | Moodle `wwwroot` values allowed to issue tokens, comma-separated; [only sites with the same administrators](#several-moodle-sites). |
| `VRROOM_SYNC_LISTEN` | `127.0.0.1:8090` | Listen address and port (port 1024–65535). The health checks connect to 127.0.0.1, so use `127.0.0.1` or `0.0.0.0`. If you change the port, change the proxy too. |
| `VRROOM_SYNC_ORIGINS` | origins of the issuers | Browser origins allowed to open the WebSocket. |
| `VRROOM_SYNC_MAX_ROOM_PEERS` | 50 | Largest room (2–100). |
| `VRROOM_SYNC_MAX_ROOMS` | 1000 | Rooms at the same time. |
| `VRROOM_SYNC_MAX_CONNECTIONS` | 2000 | WebSocket connections at the same time. |
| `VRROOM_SYNC_MAX_PENDING` | 200 | Connections that have not sent their token yet; at the limit the oldest is cut for a new one. |
| `VRROOM_SYNC_POSE_HZ` | 15 | Position updates sent to each browser per second (1–30). |
| `VRROOM_SYNC_GRACE_SECONDS` | 30 | Seconds before the others are told that a dropped connection has left (0–60). 30 lets a headset that was taken off for a moment, or a phone on weak Wi-Fi, come back without a leave and join. |
| `VRROOM_SYNC_LOG_LEVEL` | `info` | `error`, `warn`, `info` or `debug`. |
| `VRROOM_SYNC_EXTENSIONS` | empty | Extension modules (see `sync/extensions/README.md`). |
| `LIVEKIT_API_URL` | `http://127.0.0.1:7880` | LiveKit's API for vrroom-sync. With the key and secret set, only people in the room stay in its voice channel, and a teacher's mute is enforced there (compared every 2 seconds, every second while somebody is muted or removed). Empty: off. |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | (generated) | LiveKit API credentials (also written into LiveKit's configuration). |
| `LIVEKIT_TAG` | `v1.14.1` | LiveKit image tag for compose. The Quadlet unit names the tag itself. |
| `LIVEKIT_NODE_IP` | (required for voice) | IP address LiveKit announces to browsers. |
| `LIVEKIT_UDP_START`, `LIVEKIT_UDP_END` | 50000, 50199 | UDP range for voice. |

After a change: for compose, `podman compose up -d` (or `docker compose up -d`); for Quadlet,
`scripts/gen-secrets.sh --podman-secrets` and `systemctl --user restart vrroom-sync`. LiveKit
settings need `scripts/render-livekit-config.sh` (with `--quadlet` for Quadlet) and a LiveKit
restart.

## Voice and TURN

- LiveKit is configured **not** to discover its public address (that would contact a public STUN
  server) and announces `LIVEKIT_NODE_IP` instead. Nothing outside your host is contacted by
  default.
- Browsers send voice over UDP to the configured range; where UDP is blocked they fall back to TCP
  port 7881.
- Very restrictive networks may need TURN over TLS. LiveKit's embedded TURN is off; the template
  `livekit/livekit.yaml.template` shows how to switch it on. Rootless Podman cannot bind 443, so
  TURN/TLS uses 5349 here, which some networks block too.
- Room tokens from Moodle allow the **microphone only** (no camera, screen or data messages) and
  cap each voice room at the activity's room size.

## Testing without TLS

On a test machine without certificates, Moodle may use `http://` and `ws://` addresses (the
settings accept them for testing). Set `VRROOM_SYNC_LISTEN=0.0.0.0:8090`, use
`http://<host>:8090` as the companion address and `ws://<host>:7880` as the LiveKit address, and
open 8090 and 7880 to the test browsers. Browsers refuse the microphone on non-secure pages unless
you start them with flags that treat the site as secure. Never run a real site this way.

## Upgrading

The stack keeps no data, so upgrading is: get the new version, rebuild, restart. People in a live
room at that moment are reconnected automatically.

```sh
git pull
# Quadlet
podman build -t localhost/vrroom-sync:0.2.4 sync     # the tag of the new version, see quadlet/vrroom-sync.container
cp quadlet/*.container ~/.config/containers/systemd/ && systemctl --user daemon-reload
systemctl --user restart vrroom-sync vrroom-livekit
# compose
podman compose up -d --build                       # or: docker compose up -d --build
```

With compose, an `.env` from an older version keeps its own `LIVEKIT_TAG`, and the old voice server goes on running: compare it
with `.env.example` after each `git pull` and before the restart. `podman ps` shows the version that runs.

To move to a newer LiveKit server, change `LIVEKIT_TAG` in `.env` and the `Image=` line of
`quadlet/vrroom-livekit.container` together, then pull and restart.

## Troubleshooting

- **Health:** `curl -s http://127.0.0.1:8090/healthz` on the host, and
  `https://companion.example.org/healthz` from outside, answer for example
  `{"status":"ok","service":"vrroom-sync","protocol":1,"version":"0.2.4","features":["hands1","seats1","slides1","actors1","exhibit1","floor1","dance1","goal1","world1","fly1","poke1","follow1","message1","moderate1","onetoone1","group1"],"livekit":"ok","uptime":3600}`.
  `livekit` is `off` (voice not set up), `incomplete` (only some of `LIVEKIT_API_URL`, `LIVEKIT_API_KEY`,
  `LIVEKIT_API_SECRET` set), `unknown` (not checked yet), `ok`, `unauthorised` (LiveKit refuses the key or
  secret) or `unreachable` (no answer). vrroom-sync asks LiveKit once a minute. `status` is `degraded` when
  voice is set up but LiveKit is `incomplete`, `unauthorised` or `unreachable`: rooms work, voice does not.
  The answer is always HTTP 200 while the service runs. Moodle's connection test receives the same status,
  plus the number of rooms and people, in the authenticated challenge answer, and two pre-flight keys:
  `origin` (`allowed`, or `refused` when Moodle's address is missing from `VRROOM_SYNC_ORIGINS`, so
  browsers would be turned away) and `limits` (the largest room and the number of rooms), and the
  connections refused in the last hour, counted per reason (`refused`, below; for all the sites that share this
  companion, since a refused connection cannot be tied to one site). Pages of an
  allowed site may also read `/healthz` from the student's browser (CORS), to tell whether the
  companion can be reached from that network.
- **Refused connections:** each refusal writes a `join_refused` warning with a `reason` (at most once a
  minute per reason; `suppressed` counts the ones left out): `signature` (the Moodle secret differs from
  `VRROOM_SYNC_SECRET`), `issuer` (Moodle's address is not in `VRROOM_SYNC_ISSUERS`), `expired` or `times`
  (the clocks differ, or the token is old), `origin` (the page's site is not in `VRROOM_SYNC_ORIGINS`),
  `subprotocol` (an incompatible browser script or a proxy that strips the header), `purpose`, `claims`,
  `shape` or `protocol` (not a VR room browser), `full` or `busy` (capacity). `session_protocol` with reason
  `malformed` means a browser kept sending messages this service could not read and was closed with 4000:
  usually the VR room plugin and the stack are from different versions.
- **Logs:** `journalctl --user -u vrroom-sync -u vrroom-livekit` (Quadlet), or `podman compose logs` /
  `docker compose logs`. `vrroom-sync` writes one JSON line per event; a `config_error` line names the
  variable that is wrong, then the service exits. LiveKit logs at level `warn`: look there for
  configuration errors after a start.
- **Admin test fails at "proved that it knows the shared secret":** the `secret` setting in Moodle
  and `VRROOM_SYNC_SECRET` differ, or another server answers at that address. "Does not accept tokens
  from this site": add Moodle's `wwwroot` to `VRROOM_SYNC_ISSUERS`. "Clock differs": synchronise the
  clocks (NTP) of both servers.
- **Browsers cannot join although the admin test passes:** check the browser check on the test
  page; the proxy must pass the WebSocket upgrade for `/sync`, and `VRROOM_SYNC_ORIGINS` must contain
  the Moodle site's origin (the default takes it from `VRROOM_SYNC_ISSUERS`).
- **No voice:** check the LiveKit settings and the firewall (UDP range and 7881/tcp), and that
  `LIVEKIT_NODE_IP` is the address browsers can reach.

WebSocket close codes of `vrroom-sync` (visible in the browser's developer tools):

| Code | Meaning | What the browser does |
|---|---|---|
| 1000 | Normal close (the person left) | — |
| 1001 | The service is shutting down (restart, upgrade) | reconnects |
| 1006 | Connection lost (no close frame) | reconnects |
| 1009 | Message too large | gives up while joining, reconnects when in the room |
| 4000 | Protocol error | gives up while joining, reconnects when in the room |
| 4001 | No token within 5 seconds of connecting | reconnects |
| 4008 | The browser could not keep up (too much unsent data) | reconnects |
| 4401 | Token invalid or expired (wrong secret, wrong purpose, bad clock) | asks Moodle for a new token once |
| 4403 | Moodle site (issuer) or browser origin not allowed | gives up: check `VRROOM_SYNC_ISSUERS` / `VRROOM_SYNC_ORIGINS` |
| 4409 | The same person joined again elsewhere (another tab or room) | leaves |
| 4410 | Session expired (no renewed token in time) | asks Moodle for a new token |
| 4412 | A teacher removed this person from the live room (also when they try again before the room empties) | gives up: "A teacher removed you from this live room" |
| 4429 | Too many messages | gives up while joining, reconnects when in the room |
| 4503 | Room full | shows "The live room is full" |
| 4504 | Service full (connections or rooms) | gives up while joining, reconnects when in the room |

Reconnection waits 1, 2, 4, 8, then 15 seconds between attempts and gives up after 2 minutes.

## Privacy

- **vrroom-sync** sees, while a person is in a room: a pseudonymous peer id (made by Moodle from the
  user and activity with a secret salt; it is not the user id), the full name, whether it is an
  attempt or a teacher's preview, the latest position and state, and the browser's IP address
  (through the proxy, as the connection's source). In a making room (mod_vrmakerspace), it also keeps
  up to 50 000 recent sculpting and modelling operations in memory (geometry and selections of it only, each stamped with the sender's
  pseudonymous peer id) so that people who join late can catch up; see
  [sync/README.md](sync/README.md). Nothing is written to disk; everything is gone when the room is
  empty. Every 30 s it gives each student's browser whose Moodle asked for it a signed presence receipt (the same
  pseudonymous peer id, the room id and the time; feature `present1`), which the browser passes to Moodle, where the
  student's attempt records that they were in that room. The relay keeps no record of them.
- **LiveKit** sees the same peer id and name, the IP address, and the voice while the microphone is
  on. It relays voice and records nothing.
- **Other participants** see the name, position, state and voice, but **not** the IP address.
- **Logging:** `vrroom-sync` logs no personal data. LiveKit runs at level `warn`, which keeps
  participant identities and room names out of its log. The site's reverse proxy logs client IP
  addresses as it does for any page; no token or name appears in a URL.
- The Moodle plugin `vrroomruntime_companion` declares both services as external locations in its
  privacy metadata.

## Licences

- This repository (vrroom-sync, configuration, scripts, documentation): **GNU GPL v3 or later**, see
  [`LICENSE`](LICENSE). © 2026 Adam Jenkins.
- **LiveKit server** is © LiveKit, Inc. under the **Apache License 2.0**. It is not included in this
  repository: the image `docker.io/livekit/livekit-server` is pulled when you install. The
  configuration template follows LiveKit's documented configuration format.
- **ws** (the WebSocket library of vrroom-sync) is under the **MIT** licence and installed from npm
  when the image is built (exact version in `sync/package-lock.json`).
- The `node:22.24.0-alpine3.25` base image contains Node.js (MIT) and Alpine Linux packages under their own
  licences.
