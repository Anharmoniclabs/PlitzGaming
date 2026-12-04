use engine_core::{Game, DT};
use engine_server::protocol::{ClientPacket, Controls, ServerPacket, MAX_PACKET};
use engine_server::{drive, Session, IDLE_TICKS};
use std::io;
use std::net::UdpSocket;

fn socket(server: &Session) -> UdpSocket {
    let s = UdpSocket::bind("127.0.0.1:0").unwrap();
    s.connect(server.addr().unwrap()).unwrap();
    s.set_nonblocking(true).unwrap();
    s
}
fn send(socket: &UdpSocket, packet: ClientPacket) {
    socket.send(&packet.encode()).unwrap();
}
fn receive(socket: &UdpSocket) -> Vec<ServerPacket> {
    let mut b = [0; MAX_PACKET];
    let mut packets = Vec::new();
    loop {
        match socket.recv(&mut b) {
            Ok(n) => {
                let message = ServerPacket::decode(&b[..n]).expect("valid server message");
                if !matches!(message, ServerPacket::Baseline { .. }) {
                    packets.push(message)
                }
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
            Err(e) => panic!("receive failed: {e}"),
        }
    }
    packets
}
fn welcome(packets: &[ServerPacket], expected_nonce: u32) -> u32 {
    packets
        .iter()
        .find_map(|p| match p {
            ServerPacket::Welcome {
                nonce,
                id,
                seed: 42,
            } if *nonce == expected_nonce => Some(*id),
            _ => None,
        })
        .expect("client welcome")
}
#[test]
fn real_udp_clients_share_authority_and_reject_stale_inputs() {
    let mut server = Session::bind("127.0.0.1:0".parse().unwrap(), 42).unwrap();
    let a = socket(&server);
    let b = socket(&server);
    send(&a, ClientPacket::Hello { nonce: 10 });
    send(&b, ClientPacket::Hello { nonce: 11 });
    server.advance().unwrap();
    let aid = welcome(&receive(&a), 10);
    let bid = welcome(&receive(&b), 11);
    assert_ne!(aid, bid);
    let fast = Controls {
        steer: 0,
        buttons: 1,
    };
    let slower = Controls {
        steer: 10,
        buttons: 0,
    };
    let mut expected = Game::new(42);
    drive(&mut expected, Controls::default());
    for seq in 1..=59 {
        send(
            &a,
            ClientPacket::Input {
                id: aid,
                seq,
                controls: fast,
            },
        );
        // Delayed and duplicate input must never overwrite the current controls.
        send(
            &a,
            ClientPacket::Input {
                id: aid,
                seq: seq - 1,
                controls: slower,
            },
        );
        send(
            &b,
            ClientPacket::Input {
                id: bid,
                seq,
                controls: slower,
            },
        );
        // An input carrying a different peer's id is also ignored.
        send(
            &b,
            ClientPacket::Input {
                id: aid,
                seq: 999,
                controls: slower,
            },
        );
        server.advance().unwrap();
        drive(&mut expected, fast);
        let x = receive(&a);
        let y = receive(&b);
        assert_eq!(x, y);
        if (seq + 1) % 3 == 0 {
            let [ServerPacket::Snapshot { tick, racers }] = x.as_slice() else {
                panic!("missing snapshot at {seq}")
            };
            assert_eq!(*tick, u64::from(seq + 1));
            assert_eq!(racers.len(), 2);
            let local = racers.iter().find(|r| r.id == aid).unwrap();
            assert_eq!(local.applied_input, seq);
            assert_eq!(local.distance, expected.snapshot().distance);
            assert_eq!(local.speed, expected.snapshot().speed);
            let other = racers.iter().find(|r| r.id == bid).unwrap();
            assert!(local.distance >= other.distance);
        }
    }
    assert!(expected.snapshot().speed > DT);
    send(&a, ClientPacket::Leave { id: aid });
    server.advance().unwrap();
    send(&a, ClientPacket::Hello { nonce: 12 });
    server.advance().unwrap();
    let new_id = welcome(&receive(&a), 12);
    assert_ne!(new_id, aid);
    send(
        &a,
        ClientPacket::Input {
            id: aid,
            seq: 999,
            controls: fast,
        },
    );
    server.advance().unwrap();
    let joined = receive(&a);
    let [ServerPacket::Snapshot { racers, .. }] = joined.as_slice() else {
        panic!("rejoined session")
    };
    assert_eq!(
        racers
            .iter()
            .find(|r| r.id == new_id)
            .unwrap()
            .applied_input,
        0
    );
}

#[test]
fn peer_slots_expire_and_repeated_hello_is_idempotent() {
    let mut server = Session::bind("127.0.0.1:0".parse().unwrap(), 42).unwrap();
    let a = socket(&server);
    send(&a, ClientPacket::Hello { nonce: 50 });
    server.advance().unwrap();
    let id = welcome(&receive(&a), 50);
    send(&a, ClientPacket::Hello { nonce: 50 });
    server.advance().unwrap();
    assert_eq!(welcome(&receive(&a), 50), id);
    for _ in 0..=IDLE_TICKS {
        server.advance().unwrap();
        receive(&a);
    }
    send(&a, ClientPacket::Hello { nonce: 51 });
    server.advance().unwrap();
    assert_ne!(welcome(&receive(&a), 51), id);
}
#[test]
fn invalid_packets_and_truncated_payloads_are_rejected() {
    let packet = ClientPacket::Input {
        id: 1,
        seq: 1,
        controls: Controls {
            steer: 127,
            buttons: 7,
        },
    }
    .encode();
    for len in 0..packet.len() {
        assert!(ClientPacket::decode(&packet[..len]).is_none())
    }
    let mut bad = packet.clone();
    bad[3] = 1;
    assert!(ClientPacket::decode(&bad).is_none());
    let mut bad = packet.clone();
    bad[13] = 128;
    assert!(ClientPacket::decode(&bad).is_none());
    let mut bad = packet;
    bad[14] = 16;
    assert!(ClientPacket::decode(&bad).is_none());
    let mut snap = ServerPacket::Snapshot {
        tick: 20,
        racers: vec![],
    }
    .encode();
    snap[13] = 9;
    assert!(ServerPacket::decode(&snap).is_none());
}
