# Streamed city world

```sh
cargo run -p engine-world --example stream_city
cargo test -p engine-world
```

`World` asynchronously generates integer-coordinate city blocks with a shared elevation sample along every edge. A block has a 17 × 17 ground vertex grid, 16 procedural building lots and a versioned content digest. A fixed CPU worker pool computes immutable assets. The example submits three neighboring blocks, compares runs with one and four workers, checks both seams and exercises a failed reload and an in-flight unload.

Schedule a coordinate with `request(coord, generator_version, publish_tick)`. At a simulation tick, call `advance_to`. A `Waiting` result leaves the visible world and committed tick unchanged. Once all due jobs complete, their results publish in tick/coordinate order. A headless caller may use `wait_to` with a timeout. Callers apply `unload` at their own authoritative command boundary.

The capacity passed to `World::new` bounds active coordinates, outstanding jobs and the event history. A full history evicts its oldest event and increments `dropped_events`. A rejected admission leaves the previous request intact. A superseded job may finish, but its ticket cannot publish obsolete content. A failed reload retains the old block.

An entity handle identifies one resident coordinate. Unload invalidates that generation. An `Arc<Chunk>` obtained earlier keeps those exact immutable bytes alive until its last consumer releases them, including across a successful reload.

This native example exercises procedural streaming independently of the browser circuit.

## Navigation

Use `navigation::NavGrid::from_chunk` on a published chunk to build a four-connected occupancy grid from its generated building lots. Caller-defined closures can be applied before routing. A* returns the shortest path when found and reports blocked endpoints, an unreachable goal, or an exhausted expansion budget. Run `cargo run -p engine-world --example route_city` for the streamed native example, or open the **Route planner** in the track workshop.
