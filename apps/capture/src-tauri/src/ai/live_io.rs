//! One session's two small tasks, from the owner's side. They know nothing of the rules.
//!
//! - The writer takes frames from a small bounded channel (`WRITER_SLOTS`) and sends them one at a time, each with a
//!   `SEND_TIMEOUT`; after every send it wakes the owner, which then pumps more audio. The owner never queues audio
//!   past the channel's room, so what a slow uplink holds back stays in the side's drop-oldest queue (the real bound
//!   on memory), and a session that dies takes at most the few parcels in the channel with it. One slot is kept free
//!   for the flush, which must not be refused. Closing is dropping: the writer sends what is queued, then closes.
//! - The reader hands every message to the owner and reports how the session ended. Only a close with a failure code,
//!   or an error, is a failure.
//!
//! Nothing here logs.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{mpsc, oneshot, Notify};
use tokio::time::timeout;

use super::live::{LiveVendor, ServerMsg};
use super::live_machine::{End, Session};
use super::live_socket::{Dial, Inbound, Opened, WsSink, WsStream};
use crate::ai::AiError;

/// A write that takes longer than this is a dead socket.
pub(super) const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// Closing may wait this long for the vendor; then the socket is dropped.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
/// Frames the writer's channel holds: 800 ms of audio.
pub(super) const WRITER_SLOTS: usize = 8;

/// What happens to a side's sessions, told to the owner.
pub(super) enum Ev<D: Dial> {
    /// A connect attempt is over.
    Connected { side: usize, result: Result<Opened<D>, AiError> },
    Msg { side: usize, session: Session, msg: ServerMsg },
    /// The session's socket ended, or a write failed. Reported at most once per session by its own tasks; the owner
    /// acts on the first report for the session it still holds.
    Ended { side: usize, session: Session, end: End },
}

/// A session's two tasks, from the owner's side. Dropping it closes the writer; `close` also stops the reader.
pub(super) struct Io {
    pub(super) session: Session,
    out: mpsc::Sender<String>,
    kill: Option<oneshot::Sender<()>>,
}

impl Io {
    pub(super) fn spawn<V: LiveVendor, D: Dial>(vendor: V, side: usize, session: Session, opened: Opened<D>, events: mpsc::UnboundedSender<Ev<D>>, wake: Arc<Notify>) -> Io {
        let (out, frames) = mpsc::channel(WRITER_SLOTS);
        let (kill, killed) = oneshot::channel();
        let Opened { sink, stream } = opened;
        tokio::spawn(write_task::<D>(sink, frames, events.clone(), wake, side, session));
        tokio::spawn(read_task::<V, D>(vendor, stream, killed, events, side, session));
        Io { session, out, kill: Some(kill) }
    }

    /// Whether an audio frame may go now: the last slot is the flush's.
    pub(super) fn has_room(&self) -> bool {
        !self.out.is_closed() && self.out.capacity() > 1
    }

    /// A frame, if there is room for it in the channel. False when it was not taken.
    pub(super) fn try_frame(&self, frame: String) -> bool {
        self.out.try_send(frame).is_ok()
    }

    pub(super) fn close(mut self) {
        if let Some(kill) = self.kill.take() {
            let _ = kill.send(());
        }
    }
}

/// The session's writer: frames out one at a time, then the close.
async fn write_task<D: Dial>(mut sink: D::Sink, mut frames: mpsc::Receiver<String>, events: mpsc::UnboundedSender<Ev<D>>, wake: Arc<Notify>, side: usize, session: Session) {
    while let Some(frame) = frames.recv().await {
        if !matches!(timeout(SEND_TIMEOUT, sink.send(frame)).await, Ok(Ok(()))) {
            let _ = events.send(Ev::Ended { side, session, end: End::Failed });
            return;
        }
        wake.notify_one();
    }
    let _ = timeout(CLOSE_TIMEOUT, sink.close()).await;
}

/// How a close frame ends the session: an orderly code (or none) is clean, anything else is a failure.
pub(super) fn end_for_close(code: Option<u16>) -> End {
    if matches!(code, None | Some(1000 | 1001 | 1005)) {
        End::Clean
    } else {
        End::Failed
    }
}

/// The session's reader: every message to the owner, and the end of the session. It stops when told to.
async fn read_task<V: LiveVendor, D: Dial>(vendor: V, mut stream: D::Stream, mut kill: oneshot::Receiver<()>, events: mpsc::UnboundedSender<Ev<D>>, side: usize, session: Session) {
    let end = loop {
        tokio::select! {
            _ = &mut kill => return,
            item = stream.next() => match item {
                Some(Ok(Inbound::Text(raw))) => {
                    let _ = events.send(Ev::Msg { side, session, msg: vendor.parse(&raw) });
                }
                Some(Ok(Inbound::Close { code, .. })) => break end_for_close(code),
                Some(Err(_)) => break End::Failed,
                None => break End::Clean,
            },
        }
    };
    let _ = events.send(Ev::Ended { side, session, end });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_failure_codes_count_as_a_failure() {
        for code in [None, Some(1000), Some(1001), Some(1005)] {
            assert_eq!(end_for_close(code), End::Clean, "{code:?}");
        }
        for code in [1002, 1006, 1008, 1011, 1012, 4000] {
            assert_eq!(end_for_close(Some(code)), End::Failed, "{code}");
        }
    }
}
