//! The socket behind the live transcriber, as three small traits so the tests need no network: `Dial` opens a socket
//! with a bearer token, `WsSink` writes text frames and closes, `WsStream` reads what the vendor says. `Send`
//! futures, because the sessions run on tasks. The real one (`TungsteniteDial`) is `tokio-tungstenite` with rustls:
//! the ring provider and the system's roots, built here rather than left to a default. The token goes in the
//! `Authorization` header, marked sensitive. A server that answers the upgrade with an HTTP status comes back as
//! `DialError::Refused`, so the caller can classify it like a REST answer. Binary frames are read as text, since the
//! vendor may send its JSON either way. Never let a logger take `tungstenite` above `warn`: at trace level it prints
//! frames with their payloads (the transcript and the audio).

use std::future::Future;
use std::sync::{Arc, OnceLock};

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::Message;
use tokio_tungstenite::{connect_async_tls_with_config, Connector, MaybeTlsStream, WebSocketStream};

/// What a socket gives the reader.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Inbound {
    Text(String),
    /// A close frame: its code (none if it carried none) and reason.
    Close { code: Option<u16>, reason: String },
}

/// The socket failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SocketError;

/// Why the upgrade did not happen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DialError {
    /// The server answered the upgrade with an HTTP status.
    Refused { status: u16, body: String },
    /// No answer: DNS, TCP, TLS.
    Failed,
}

pub(crate) trait WsSink: Send + 'static {
    fn send(&mut self, text: String) -> impl Future<Output = Result<(), SocketError>> + Send;
    fn close(&mut self) -> impl Future<Output = ()> + Send;
}

pub(crate) trait WsStream: Send + 'static {
    /// The next thing the vendor said; `None` when the socket is over.
    fn next(&mut self) -> impl Future<Output = Option<Result<Inbound, SocketError>>> + Send;
}

/// Opens a socket with a bearer token. The real one is `TungsteniteDial`.
pub(crate) trait Dial: Send + Sync + 'static {
    type Sink: WsSink;
    type Stream: WsStream;
    fn dial(&self, url: &str, token: &str) -> impl Future<Output = Result<(Self::Sink, Self::Stream), DialError>> + Send;
}

/// A socket that has answered `setupComplete`.
pub(crate) struct Opened<D: Dial> {
    pub(super) sink: D::Sink,
    pub(super) stream: D::Stream,
}

// ---- the real socket

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub(crate) struct TungsteniteDial;

pub(crate) struct RealSink(SplitSink<Ws, Message>);
pub(crate) struct RealStream(SplitStream<Ws>);

/// The TLS config: the ring provider and the system's roots. Built once; reading the roots can take a moment, so it
/// is done off the async threads.
pub(crate) fn tls_config() -> Arc<rustls::ClientConfig> {
    let mut roots = rustls::RootCertStore::empty();
    for cert in rustls_native_certs::load_native_certs().certs {
        let _ = roots.add(cert);
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(config)
}

async fn shared_tls_config() -> Arc<rustls::ClientConfig> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    if let Some(c) = CONFIG.get() {
        return c.clone();
    }
    let built = tokio::task::spawn_blocking(tls_config).await.expect("reading the roots does not panic");
    CONFIG.get_or_init(|| built).clone()
}

impl Dial for TungsteniteDial {
    type Sink = RealSink;
    type Stream = RealStream;

    async fn dial(&self, url: &str, token: &str) -> Result<(RealSink, RealStream), DialError> {
        let mut request = url.into_client_request().map_err(|_| DialError::Failed)?;
        let mut bearer = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| DialError::Failed)?;
        bearer.set_sensitive(true);
        request.headers_mut().insert("Authorization", bearer);
        let connector = Connector::Rustls(shared_tls_config().await);
        match connect_async_tls_with_config(request, None, true, Some(connector)).await {
            Ok((ws, _)) => {
                let (sink, stream) = ws.split();
                Ok((RealSink(sink), RealStream(stream)))
            }
            Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
                let body = response.body().as_deref().map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_default();
                Err(DialError::Refused { status: response.status().as_u16(), body })
            }
            Err(_) => Err(DialError::Failed),
        }
    }
}

impl WsSink for RealSink {
    async fn send(&mut self, text: String) -> Result<(), SocketError> {
        self.0.send(Message::text(text)).await.map_err(|_| SocketError)
    }
    async fn close(&mut self) {
        let _ = self.0.close().await;
    }
}

impl WsStream for RealStream {
    async fn next(&mut self) -> Option<Result<Inbound, SocketError>> {
        loop {
            return match self.0.next().await? {
                Ok(Message::Text(t)) => Some(Ok(Inbound::Text(t.as_str().to_owned()))),
                // The vendor may send its JSON in binary frames.
                Ok(Message::Binary(b)) => Some(Ok(Inbound::Text(String::from_utf8_lossy(&b).into_owned()))),
                Ok(Message::Close(frame)) => {
                    Some(Ok(Inbound::Close { code: frame.as_ref().map(|f| u16::from(f.code)), reason: frame.map(|f| f.reason.to_string()).unwrap_or_default() }))
                }
                Ok(_) => continue, // ping, pong
                Err(_) => Some(Err(SocketError)),
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tls_config_builds_with_the_ring_provider_and_the_systems_roots() {
        let _ = tls_config(); // panics if the provider or the protocol versions are not available
    }

    #[test]
    fn the_token_header_is_marked_sensitive() {
        let mut v = HeaderValue::from_str("Bearer x").unwrap();
        v.set_sensitive(true);
        assert!(v.is_sensitive());
        let src = include_str!("live_socket.rs");
        assert!(src[..src.find("#[cfg(test)]").unwrap()].contains("bearer.set_sensitive(true)"));
    }
}
