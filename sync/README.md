# vrroom-sync

The room sync service of the vrroom-companion stack (install guide: `../README.md`). Node 22, one
dependency (`ws`), WebSocket subprotocol `vrroom-sync.1` on `/sync`.

- `src/` — the service (`server.js` is the entry point).
- `test/` — `node --test test/*.test.js` (`npm test`).
- `extensions/` — the in-process extension point (`extensions/README.md`).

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
| `{t: 'op', d}` | `d` a string of at most 1024 characters holding a JSON object whose `k` is one of `add carve smooth grab twist inflate pinch flatten shape cutshape end undo redo lock unlock save` or the mesh kinds `msel mprim mxf mext minset mbevel mloop mmerge mdel mfill mflip mmirror mbake`; known keys only are kept (see Rules). The whole frame is at most 2048 bytes (other frames keep the 4096-byte limit). 60 ops per second per session, burst 120. |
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
  bucket (40/s), so sculpting does not starve poses and states. Dropped ops count towards the abuse
  limit (400 drops within 10 s close the session with 4429).
- The ring lives in memory only, like everything else; it is gone when the room is empty.

A late joiner loads the latest snapshot from Moodle, compares its epoch with `welcome.sculpt.epoch`,
and asks for `replay {from: <snapshot seq>}` on a match, `replay {from: 0}` otherwise; on `gap` it
asks the leader to save (`{k: 'save'}` op) and loads the newer snapshot. The snapshot holds the clay,
the mesh and everyone's selection; the relay never reads it.
