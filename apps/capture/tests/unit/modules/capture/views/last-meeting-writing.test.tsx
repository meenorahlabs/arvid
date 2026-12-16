// @vitest-environment jsdom
// The last meeting on Home, between Stop and the summary: a meeting with speech says its summary is being written
// until the summary (which comes before event_end) is there; a meeting with no speech never gets one and says nothing.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { CaptureContext } from "@/modules/capture/activity/context";
import { LastMeetingCard } from "@/modules/capture/views/home-cards";
import { renderInShell } from "../../../../helpers/renderInShell";

afterEach(() => { cleanup(); });

const WRITING = "Writing the summary…";
function card(over: Record<string, unknown>) {
  const session = {
    meetingOver: true, folderName: "f", startedAt: null, durationSeconds: 0, yourLang: "en", syncStatus: "idle",
    openFolder: async () => {}, endedName: "Weekly sync", transcriptPath: "events/f/transcript.txt",
    captions: { summaries: [], phase: "live" }, ...over,
  };
  return renderInShell(<CaptureContext.Provider value={session as never}><LastMeetingCard /></CaptureContext.Provider>);
}

describe("the last meeting on Home while the summary is on its way", () => {
  it("names the meeting and says the summary is being written", () => {
    card({});
    expect(screen.getByText("Weekly sync")).toBeTruthy();
    expect(screen.getByText(WRITING)).toBeTruthy();
  });

  it("the summary replaces the line", () => {
    card({ captions: { summaries: [{ lang: "en", text: "Done." }], phase: "live" } });
    expect(screen.queryByText(WRITING)).toBeNull();
    expect(screen.getByText("Done.")).toBeTruthy();
  });

  it("after event_end with no summary, or with no transcript, it says nothing", () => {
    card({ captions: { summaries: [], phase: "ended" } });
    expect(screen.queryByText(WRITING)).toBeNull();
    cleanup();
    card({ transcriptPath: null });
    expect(screen.queryByText(WRITING)).toBeNull();
  });
});
