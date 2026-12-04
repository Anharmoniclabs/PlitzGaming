use engine_core::Game;
use engine_server::{
    drive,
    prediction::{Correction, Predictor, MAX_HISTORY},
    protocol::{ClientPacket, Controls, ServerPacket, MAX_PACKET},
    Session,
};
use std::{io, net::UdpSocket};
fn input() -> Controls {
    Controls {
        buttons: 1,
        steer: 12,
    }
}
#[test]
fn replay_pending_inputs_once_and_full_resync_on_history_overflow() {
    let mut authority = Game::new(42);
    let mut p = Predictor::new(3, 42);
    for _ in 0..4 {
        p.input(input());
    }
    drive(&mut authority, input());
    drive(&mut authority, input());
    let baseline = ServerPacket::Baseline {
        tick: 10,
        id: 3,
        seq: 2,
        save: authority.save_bytes(),
    };
    assert_eq!(p.reconcile(&baseline), Ok(Correction::Replayed(2)));
    let mut reference = authority.clone();
    drive(&mut reference, input());
    drive(&mut reference, input());
    assert_eq!(reference.save_bytes(), p.predicted().save_bytes());
    assert_eq!(p.reconcile(&baseline), Ok(Correction::Ignored));
    assert_eq!(reference.save_bytes(), p.predicted().save_bytes());
    let mut bad = authority.save_bytes();
    bad[0] ^= 1;
    assert!(p
        .reconcile(&ServerPacket::Baseline {
            tick: 11,
            id: 3,
            seq: 3,
            save: bad
        })
        .is_err());
    assert_eq!(reference.save_bytes(), p.predicted().save_bytes());
    for _ in 0..=MAX_HISTORY {
        p.input(input());
    }
    assert_eq!(p.pending(), 0);
    let fresh = ServerPacket::Baseline {
        tick: 140,
        id: 3,
        seq: 125,
        save: authority.save_bytes(),
    };
    assert_eq!(p.reconcile(&fresh), Ok(Correction::FullResync));
    assert_eq!(p.predicted().save_bytes(), authority.save_bytes());
    p.input(input());
    assert_eq!(p.pending(), 1);
}

struct Wire<T> {
    queued: Vec<(u64, T)>,
    sent: usize,
    lost: usize,
}
impl<T> Wire<T> {
    fn new() -> Self {
        Self {
            queued: vec![],
            sent: 0,
            lost: 0,
        }
    }
    /// Each direction has 50 ms nominal latency with deterministic ±20 ms jitter.
    fn enqueue(&mut self, now_us: u64, packet: T, impaired: bool) {
        let delays = [30_000, 70_000, 50_000, 50_000];
        let delay = if impaired { delays[self.sent % 4] } else { 0 };
        self.sent += 1;
        if impaired && self.sent % 20 == 0 {
            self.lost += 1;
            return;
        }
        self.queued.push((now_us + delay, packet));
    }
    fn due(&mut self, now: u64) -> Vec<T> {
        let mut due = Vec::new();
        let mut remaining = Vec::new();
        for (at, msg) in self.queued.drain(..) {
            if at <= now {
                due.push(msg)
            } else {
                remaining.push((at, msg))
            }
        }
        self.queued = remaining;
        due
    }
}
fn receive(socket: &UdpSocket) -> Vec<ServerPacket> {
    let mut b = [0; MAX_PACKET];
    let mut messages = Vec::new();
    loop {
        match socket.recv(&mut b) {
            Ok(n) => messages.push(ServerPacket::decode(&b[..n]).unwrap()),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
            Err(e) => panic!("{e}"),
        }
    }
    messages
}
struct Driver {
    socket: UdpSocket,
    predictor: Predictor,
    upstream: Wire<ClientPacket>,
    downstream: Wire<ServerPacket>,
    old: Option<ServerPacket>,
    corrections: usize,
    replayed: usize,
    stale: usize,
    converged_at: Option<u64>,
}
#[test]
fn two_udp_clients_reconcile_after_100ms_rtt_jitter_loss_and_reordering() {
    let mut server = Session::bind("127.0.0.1:0".parse().unwrap(), 42).unwrap();
    let mut drivers = Vec::new();
    for nonce in [9, 10] {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.connect(server.addr().unwrap()).unwrap();
        socket.set_nonblocking(true).unwrap();
        socket
            .send(&ClientPacket::Hello { nonce }.encode())
            .unwrap();
        server.advance().unwrap();
        let id = receive(&socket)
            .into_iter()
            .find_map(|m| {
                if let ServerPacket::Welcome { id, .. } = m {
                    Some(id)
                } else {
                    None
                }
            })
            .unwrap();
        drivers.push(Driver {
            socket,
            predictor: Predictor::new(id, 42),
            upstream: Wire::new(),
            downstream: Wire::new(),
            old: None,
            corrections: 0,
            replayed: 0,
            stale: 0,
            converged_at: None,
        });
    }
    for frame in 1..=351u64 {
        let time = frame * 1_000_000 / 60;
        for (index, d) in drivers.iter_mut().enumerate() {
            if frame <= 301 {
                let button = if frame == 301 {
                    0
                } else if frame % 37 < 8 {
                    5
                } else {
                    1
                };
                let controls = Controls {
                    buttons: button,
                    steer: if (frame / 16 + index as u64) % 2 == 0 {
                        48
                    } else {
                        -48
                    },
                };
                let packet = d.predictor.input(controls);
                d.upstream.enqueue(time, packet, frame <= 300);
            }
            for packet in d.upstream.due(time) {
                d.socket.send(&packet.encode()).unwrap();
            }
        }
        server.advance().unwrap();
        for d in &mut drivers {
            for message in receive(&d.socket) {
                if let ServerPacket::Baseline { .. } = message {
                    if frame == 28 {
                        d.old = Some(message.clone());
                    }
                    d.downstream.enqueue(time, message, frame <= 300);
                }
            }
            // Also deliver an old complete snapshot after a fresher baseline.
            if frame == 70 {
                if let Some(old) = d.old.take() {
                    d.downstream.enqueue(time, old, false);
                }
            }
            for message in d.downstream.due(time) {
                let response = d.predictor.reconcile(&message).unwrap();
                if response == Correction::Ignored {
                    d.stale += 1;
                    continue;
                }
                d.corrections += 1;
                if let Correction::Replayed(n) = response {
                    d.replayed += n;
                }
                if let ServerPacket::Baseline { seq: 301, save, .. } = message {
                    if frame > 301 && d.predictor.pending() == 0 {
                        assert_eq!(d.predictor.predicted().save_bytes(), save);
                        d.converged_at.get_or_insert(frame);
                    }
                }
            }
        }
    }
    for d in drivers {
        assert_eq!(d.upstream.lost, 15);
        assert_eq!(d.downstream.lost, 5);
        assert!(d.corrections > 80 && d.replayed > 0 && d.stale > 0);
        let recovery = d.converged_at.expect("both clients must recover") - 301;
        assert!(
            recovery <= 120,
            "position/state did not converge within two seconds"
        );
        println!("two-client impairment: lost {}/300 inputs, {}/100 baselines; {} corrections, {} pending steps replayed, stale {}, converged in {} ticks",d.upstream.lost,d.downstream.lost,d.corrections,d.replayed,d.stale,recovery);
    }
}
