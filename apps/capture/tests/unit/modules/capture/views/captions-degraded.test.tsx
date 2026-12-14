/* @vitest-environment jsdom */
// MEE-159: the stt_degraded banner. The server's "half your meeting stopped
// being transcribed" frame must be VISIBLE — before this, it was dropped on
// arrival and the meeting looked healthy end to end.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { CaptionsSection } from "@/modules/capture/views/captions";
import type { Captions } from "@arvid/core/hooks/useCaptions";

afterEach(() => cleanup());

function captions(overrides: Partial<Captions> = {}): Captions {
  return {
    source: { text: "", isFinal: false },
    translations: {},
    history: [],
    summaries: [],
    finalsCount: 0,
    translationFrames: 0,
    phase: "live",
    endReason: null,
    sttDegraded: false,
    sttDegradedLegs: { you: false, them: false, unattributed: false },
    sttDegradedEpisodes: 0,
    orphanInterimDrops: 0,
    ...overrides,
  };
}

describe("CaptionsSection degraded banner (capture)", () => {
  it("shows the warning while live and sttDegraded", () => {
    renderInShell(<CaptionsSection captions={captions({ sttDegraded: true })} isLive />);
    expect(screen.getByText(/not being written down/i)).toBeTruthy();
  });

  it("shows nothing when healthy", () => {
    renderInShell(<CaptionsSection captions={captions()} isLive />);
    expect(screen.queryByText(/not being written down/i)).toBeNull();
  });

  it("shows nothing once the meeting is over, even if the flag latched", () => {
    // Against a pre-MEE-163 server a them-leg giveup never gets a matching
    // stt_recovered, so the flag can outlive the incident — the banner is a
    // LIVE indicator only.
    renderInShell(
      <CaptionsSection
        captions={captions({ sttDegraded: true, phase: "ended" })}
        isLive={false}
      />,
    );
    expect(screen.queryByText(/not being written down/i)).toBeNull();
  });
});
