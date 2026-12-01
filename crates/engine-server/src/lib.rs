//! A bounded, authoritative UDP time-trial session over the shared racing engine.
pub mod prediction;
pub mod protocol;
use engine_core::{Game, HZ};
use protocol::{ClientPacket, Controls, RacerState, ServerPacket, MAX_PACKET, MAX_RACERS};
use std::io;
use std::net::{SocketAddr, UdpSocket};

pub const IDLE_TICKS: u64 = HZ as u64 * 10;
const INPUT_HOLD_TICKS: u64 = HZ as u64 / 4;
const SNAPSHOT_INTERVAL: u64 = 3;
const PACKETS_PER_TICK: usize = 64;

struct Peer {
    addr: SocketAddr,
    nonce: u32,
    id: u32,
    game: Game,
    controls: Controls,
    last_seen: u64,
    updated_input: u64,
    sequence: u32,
}
impl Peer {
    fn state(&self) -> RacerState {
        let s = self.game.snapshot();
        RacerState {
            id: self.id,
            applied_input: self.sequence,
            lateral: s.lateral,
            distance: s.distance,
            heading: s.yaw,
            speed: s.speed,
        }
    }
}
pub fn drive(game: &mut Game, controls: Controls) {
    game.step(
        f32::from(controls.buttons & 1),
        f32::from(controls.steer) / 127.0,
        f32::from((controls.buttons >> 1) & 1),
        controls.buttons & 4 != 0,
    );
}
pub struct Session {
    socket: UdpSocket,
    seed: u32,
    tick: u64,
    next_id: u32,
    peers: Vec<Peer>,
    // Reading an entire UDP payload also avoids Windows' truncated-datagram errors.
    receive: Box<[u8]>,
}
impl Session {
    pub fn bind(addr: SocketAddr, seed: u32) -> io::Result<Self> {
        let socket = UdpSocket::bind(addr)?;
        socket.set_nonblocking(true)?;
        Ok(Self {
            socket,
            seed,
            tick: 0,
            next_id: 0,
            peers: Vec::with_capacity(MAX_RACERS),
            receive: vec![0; 65536].into_boxed_slice(),
        })
    }
    pub fn addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }

    /// Read a bounded batch, advance each racer exactly once, then publish every third tick.
    pub fn advance(&mut self) -> io::Result<()> {
        self.tick += 1;
        self.peers.retain(|p| self.tick - p.last_seen <= IDLE_TICKS);
        for _ in 0..PACKETS_PER_TICK {
            let (len, addr) = match self.socket.recv_from(&mut self.receive) {
                Ok(data) => data,
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    ) =>
                {
                    break
                }
                // Windows can surface ICMP from a client which closed its ephemeral socket.
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::ConnectionReset
                            | io::ErrorKind::ConnectionRefused
                            | io::ErrorKind::Interrupted
                    ) =>
                {
                    continue
                }
                Err(e) => return Err(e),
            };
            if len <= MAX_PACKET {
                if let Some(packet) = ClientPacket::decode(&self.receive[..len]) {
                    self.handle(addr, packet)?;
                }
            }
        }
        for peer in &mut self.peers {
            let input = if self.tick - peer.updated_input <= INPUT_HOLD_TICKS {
                peer.controls
            } else {
                Controls::default()
            };
            drive(&mut peer.game, input);
        }
        if !self.peers.is_empty() && self.tick % SNAPSHOT_INTERVAL == 0 {
            let bytes = ServerPacket::Snapshot {
                tick: self.tick,
                racers: self.peers.iter().map(Peer::state).collect(),
            }
            .encode();
            for peer in &self.peers {
                self.send(&bytes, peer.addr)?;
                let baseline = ServerPacket::Baseline {
                    tick: self.tick,
                    id: peer.id,
                    seq: peer.sequence,
                    save: peer.game.save_bytes(),
                };
                self.send(&baseline.encode(), peer.addr)?;
            }
        }
        Ok(())
    }
    fn handle(&mut self, addr: SocketAddr, packet: ClientPacket) -> io::Result<()> {
        let index = self.peers.iter().position(|p| p.addr == addr);
        match packet {
            ClientPacket::Hello { nonce } => {
                let id = match index {
                    Some(i) if self.peers[i].nonce == nonce => {
                        self.peers[i].last_seen = self.tick;
                        self.peers[i].id
                    }
                    Some(_) => return Ok(()),
                    None if self.peers.len() < MAX_RACERS => {
                        loop {
                            self.next_id = self.next_id.wrapping_add(1).max(1);
                            if self.peers.iter().all(|p| p.id != self.next_id) {
                                break;
                            }
                        }
                        let id = self.next_id;
                        self.peers.push(Peer {
                            addr,
                            nonce,
                            id,
                            game: Game::new(self.seed),
                            controls: Controls::default(),
                            last_seen: self.tick,
                            updated_input: self.tick,
                            sequence: 0,
                        });
                        id
                    }
                    None => return Ok(()),
                };
                self.send(
                    &ServerPacket::Welcome {
                        nonce,
                        id,
                        seed: self.seed,
                    }
                    .encode(),
                    addr,
                )?;
            }
            ClientPacket::Input { id, seq, controls } => {
                if let Some(peer) = index.map(|i| &mut self.peers[i]).filter(|p| p.id == id) {
                    let diff = seq.wrapping_sub(peer.sequence);
                    if diff > 0 && diff < 1 << 31 {
                        peer.controls = controls;
                        peer.sequence = seq;
                        peer.updated_input = self.tick;
                        peer.last_seen = self.tick;
                    }
                }
            }
            ClientPacket::Leave { id } => {
                if let Some(i) = index.filter(|i| self.peers[*i].id == id) {
                    self.peers.remove(i);
                }
            }
        }
        Ok(())
    }
    fn send(&self, bytes: &[u8], addr: SocketAddr) -> io::Result<()> {
        match self.socket.send_to(bytes, addr) {
            Ok(_) => Ok(()),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::ConnectionReset
                        | io::ErrorKind::ConnectionRefused
                        | io::ErrorKind::Interrupted
                ) =>
            {
                Ok(())
            }
            Err(e) => Err(e),
        }
    }
}
