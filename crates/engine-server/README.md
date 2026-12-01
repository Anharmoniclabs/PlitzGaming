# Authoritative racing session

Run a local multiplayer time trial with the same Rust vehicle simulation used by the browser game. Each client controls one racer. The server fixes simulation time at 60 Hz, accepts sequenced inputs and distributes a shared snapshot and a per-racer correction at 20 Hz. The native probe predicts its own movement immediately and reconciles against that authoritative state. Each racer has its own AI field and collides with the track and AI. Human participants race as ghosts relative to one another.

## Run

Start the server in one terminal and open two further terminals for the probe clients.

```sh
cargo run -p engine-server --release -- serve 127.0.0.1:41730
cargo run -p engine-server --release -- probe 127.0.0.1:41730 180
```

A probe joins, accelerates for the requested number of server ticks, prints live peer count, acknowledged inputs, distance and speed, then leaves. The final number defaults to 180 ticks. The server defaults to loopback. The Sites build runs the single-player game locally in WebAssembly. This UDP tool is a separate native entry point.

```sh
cargo test -p engine-server
cargo run -p engine-server --release -- profile 10000
```

The profiler times vehicle simulation and snapshot extraction, and prints p50, p95, p99 and an authoritative state signature. The clock and sampling overhead are included. Compare signatures with the same build, CPU path and inputs. Graphics, networking and presentation time are outside this CPU measurement.

## Wire protocol

Each UDP datagram starts with the four bytes `50 4c 5a 02` (magic and version), followed by an unsigned message type byte. Fields are little-endian. Receivers check version and exact length. All motion values in snapshots use IEEE-754 binary32.

| Type | Payload | Behavior |
| --- | --- | --- |
| 1 · hello | nonce u32 | Repeating the same hello from the same endpoint returns its existing racer ID. |
| 2 · welcome | nonce u32, racer ID u32, track seed u32 | Clients match the request nonce before accepting the assignment. |
| 3 · input | racer ID u32, sequence u32, steering i8, buttons u8 | Sequence starts at 1. Steering ranges from -127 to 127. Throttle, brake and boost are bits 0, 1 and 2. |
| 4 · snapshot | tick u64, racer count u8, racer records | Each record contains ID u32, last accepted input sequence u32 and four f32 fields for lateral offset in m, total distance in m, yaw in rad and speed in m/s. |
| 5 · leave | racer ID u32 | Releases the sender's assigned slot. A later join starts a new run. |
| 6 · baseline | tick u64, racer ID u32, acknowledged input u32, full engine save | Restores the local racer's complete physics, AI and timing checkpoint. The save records the course identity, and the client supplies the matching course. |

The server accepts up to eight endpoints, drains up to 64 datagrams per tick, and drops duplicate or older input. A peer can only update its own current ID. Controls return to neutral after 15 ticks without a fresh input. An inactive peer expires after 600 ticks. The client uses a wall-clock deadline and discards stale snapshots. Authority and client are intended for local or trusted-network testing.

## Prediction and recovery

The client samples controls at 60 Hz, advances its own copy of the racing simulation and retains at most 120 input ticks. On a newer valid baseline it restores the authoritative state, discards inputs through the acknowledged sequence and replays the remaining samples in order. Duplicate or older baselines have no effect. Full history stops speculation until a new authoritative checkpoint restores the client. Each baseline is independent of earlier datagrams.

The per-peer bandwidth at the eight-racer cap is at most 206 bytes for the shared snapshot plus 197 bytes for the personalized baseline per 20 Hz update (8,060 bytes/s of server payload, excluding joins and UDP/IP headers). Input datagrams are 15 bytes; each peer sends up to 60 per second.

The loopback impairment regression uses two real UDP clients and a virtual clock. Delay queues impose 50 ms nominal delay with ±20 ms jitter in each direction, drop every twentieth input and correction and inject a stale correction. After 300 input ticks and a final neutral control, it requires both clients to match the full authoritative checkpoint within two seconds. Run it with `cargo test -p engine-server two_udp_clients_reconcile -- --nocapture`.
