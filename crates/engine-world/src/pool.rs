use super::chunk::{generate, Chunk, Coord, GenerateError};
use std::sync::{
    atomic::AtomicBool,
    mpsc::{self, Receiver, SyncSender, TrySendError},
    Arc, Mutex,
};
use std::{io, thread};
pub(crate) struct Work {
    pub ticket: u64,
    pub coord: Coord,
    pub version: u32,
    pub cancelled: Arc<AtomicBool>,
}
pub(crate) struct Done {
    pub ticket: u64,
    pub data: Result<Chunk, GenerateError>,
}
pub(crate) struct Pool {
    jobs: Option<SyncSender<Work>>,
    pub results: Receiver<Done>,
    threads: Vec<thread::JoinHandle<()>>,
}
impl Pool {
    pub fn new(seed: u32, workers: usize, capacity: usize) -> io::Result<Self> {
        let (jobs, queue) = mpsc::sync_channel::<Work>(capacity);
        let queue = Arc::new(Mutex::new(queue));
        let (send, results) = mpsc::channel();
        let mut pool = Self {
            jobs: Some(jobs),
            results,
            threads: Vec::new(),
        };
        for n in 0..workers {
            let jobs = Arc::clone(&queue);
            let send = send.clone();
            pool.threads.push(
                thread::Builder::new()
                    .name(format!("city-chunks-{n}"))
                    .spawn(move || loop {
                        let task = {
                            let lock = jobs.lock().expect("job receiver poisoned");
                            lock.recv()
                        };
                        let Ok(job) = task else { break };
                        let data = generate(seed, job.coord, job.version, &job.cancelled);
                        if send
                            .send(Done {
                                ticket: job.ticket,
                                data,
                            })
                            .is_err()
                        {
                            break;
                        }
                    })?,
            );
        }
        Ok(pool)
    }
    pub fn submit(&self, work: Work) -> Result<(), TrySendError<Work>> {
        self.jobs.as_ref().expect("pool is running").try_send(work)
    }
}
impl Drop for Pool {
    fn drop(&mut self) {
        self.jobs.take();
        for worker in self.threads.drain(..) {
            let _ = worker.join();
        }
    }
}
