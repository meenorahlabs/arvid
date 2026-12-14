// The open build's twin of assistSeam.ts: Capture's session makes no Help calls.
// Every name the full twin exports, doing nothing; the shapes match so the
// session's inline Help logic runs on empty input.
import type { AssistFrame } from "@/modules/capture/lib/assistFrame";

type AskOutcome =
  | { kind: "accepted"; status: AssistFrame["status"] | "unknown" }
  | { kind: "notEnabled" }
  | { kind: "notConfigured" }
  | { kind: "gone" }
  | { kind: "http"; status: number }
  | { kind: "network" };

const NO_FRAMES: AssistFrame[] = Object.freeze([]) as unknown as AssistFrame[];

export function useAssistFrames(_stream: unknown, _enabled: boolean, _eventId: string | null): AssistFrame[] {
  return NO_FRAMES;
}

export function useAssistSave(
  _frames: readonly AssistFrame[],
  _folder: string | null,
  _enabled: boolean,
  _onTrace?: (type: string, data?: unknown) => void,
  _onWritten?: (askId: string, status: AssistFrame["status"]) => void,
): void {}

export function postEventAsk(
  _baseUrl: string,
  _token: string,
  _eventId: string,
  _ask: unknown,
  _fetchImpl?: typeof fetch,
): Promise<AskOutcome> {
  return Promise.resolve({ kind: "notEnabled" });
}
