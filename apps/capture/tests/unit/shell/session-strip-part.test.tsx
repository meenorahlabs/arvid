// @vitest-environment jsdom
// The session strip's second line. Under line one (the red dot, the time, the name, the sound dots and Stop, which
// stays exactly as it is) the module's notice sits on the left and, for a busy module that declares a strip part,
// that part sits at the line's right end. The part is one group: when notice and part do not fit side by side, the
// whole part moves under the notice, never item by item. A module that is not busy shows nothing on the strip.
import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { MicIcon } from "lucide-react";
import { SessionStrip } from "@/shell/SessionStrip";
import { makeT } from "@/shell/services";
import type { ModuleDefinition, ModuleStatus } from "@/shell/contract";

const NOTICE = "Let everyone in the meeting know they are being recorded.";
const CREDITS = "Paid by Kari Nordmann · 151 credits left · about 15 min";
const capture: ModuleDefinition = { id: "capture", title: "Capture", icon: MicIcon };
const other: ModuleDefinition = { id: "other", title: "Other", icon: MicIcon };
const LIVE: ModuleStatus = {
  busy: true, label: "live", stopLabel: "Stop", stop: () => {}, startedAt: Date.now(), name: "Weekly planning",
  health: [{ id: "you", label: "Your mic", state: "ok" }, { id: "them", label: "Call audio", state: "ok" }],
  notice: NOTICE,
};
const PART = <><span>{CREDITS}</span><button type="button">Open folder</button></>;
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`);
const strip = (status: ModuleStatus, parts?: Map<string, ReactNode>) =>
  render(<SessionStrip modules={[capture]} statuses={new Map([["capture", status]])} t={makeT("en")} parts={parts} />);

describe("the session strip's second line", () => {
  it("draws a busy module's part on the notice's line, at its right end, as one group holding all its items", () => {
    strip(LIVE, new Map([["capture", PART]]));
    const line = slot("session-notice-line")!;
    const part = slot("session-part")!;
    expect(line.contains(part)).toBe(true);
    expect(line.firstElementChild?.textContent).toBe(NOTICE);
    expect(line.lastElementChild).toBe(part);
    expect(part.textContent).toBe(`${CREDITS}Open folder`);
    expect(part.className.split(" ")).toEqual(expect.arrayContaining(["ml-auto", "flex", "flex-wrap", "justify-end"]));
    expect(line.className.split(" ")).toEqual(expect.arrayContaining(["basis-full", "flex", "flex-wrap"]));
  });

  it("line one holds nothing of the part: Stop, the name and the sound dots are not on the part's line", () => {
    strip(LIVE, new Map([["capture", PART]]));
    const line = slot("session-notice-line")!;
    expect(line.contains(screen.getByRole("button", { name: "Stop" }))).toBe(false);
    expect(line.contains(slot("session-name"))).toBe(false);
    expect(line.contains(slot("session-health"))).toBe(false);
    expect(line.contains(slot("session-time"))).toBe(false);
  });

  it("with no notice (starting, finishing) the part stands alone on that line, at its right end", () => {
    const { notice: _none, ...quiet } = LIVE;
    strip(quiet, new Map([["capture", PART]]));
    const line = slot("session-notice-line")!;
    expect(line.children).toHaveLength(1);
    expect(line.firstElementChild).toBe(slot("session-part"));
  });

  it("the notice alone keeps today's sentence on that line, with no part drawn", () => {
    strip(LIVE);
    expect(slot("session-notice-line")?.textContent).toBe(NOTICE);
    expect(slot("session-part")).toBeNull();
  });

  it("draws no part for a module that is not busy, and no second line where there is neither a notice nor a part", () => {
    const { notice: _none, ...quiet } = LIVE;
    render(
      <SessionStrip modules={[capture, other]} statuses={new Map([["capture", quiet], ["other", { busy: false }]])} t={makeT("en")}
        parts={new Map([["other", <span key="o">Not busy</span>]])} />,
    );
    expect(screen.queryByText("Not busy")).toBeNull();
    expect(slot("session-part")).toBeNull();
    expect(slot("session-notice-line")).toBeNull();
  });
});
