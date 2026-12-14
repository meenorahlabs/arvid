// The sentences Rust's Connect and Disconnect answer when the person can act on them
// (src-tauri/src/arvid_connect.rs), each exactly as Rust writes it. The Arvid card shows
// one of these as it is; any other failure reads as a plain "could not connect" or
// "could not disconnect" line and the text goes to the log.
export const CONNECT_PLAIN: readonly string[] = [
  "Stop the meeting first, then connect",
  "Stop the meeting first, then disconnect",
  "Arvid is already connecting",
  "Cancel the connect first, then disconnect",
  "This setup has no Arvid account website. Import the setup file from your Arvid account",
  "The browser could not be opened",
  "No answer from the browser. Press Connect again",
  "The Arvid account website could not be reached. Press Connect again",
  "The Arvid account did not accept this computer. Press Connect again",
  "The Arvid account sent no key. Press Connect again",
  "The setup changed while connecting. Press Connect again",
];
