// @vitest-environment jsdom
// The recording screen's Team / Private choice: the box's pick until Start, latched at Start, then the running
// meeting's own choice. While the connection is lost a running Team meeting keeps its line so it can still be made
// Private, and only Private: Team needs the connection.
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useTeamChoice } from "@/modules/capture/hooks/useTeamChoice";
import type { TeamLook } from "@/lib/teamView";

const look = (state: TeamLook["state"], newMeetings: TeamLook["newMeetings"] = null): TeamLook => ({ state, newMeetings });
type Props = { view: TeamLook | null; running: boolean };
const mount = () => renderHook(({ view, running }: Props) => useTeamChoice(view, running), { initialProps: { view: look("connected", "team"), running: false } as Props });

describe("the recording screen's Team / Private choice", () => {
  it("shows the company's choice until the person picks, latches it at Start, and starts the next meeting from the company's choice", () => {
    const { result, rerender } = mount();
    expect(result.current.shown).toBe("team");
    act(() => result.current.pick("private"));
    expect(result.current.shown).toBe("private");
    let latched = "";
    act(() => { latched = result.current.latch(); });
    expect(latched).toBe("private");
    expect(result.current.meeting).toBe("private");
    expect(result.current.shown, "the pick is cleared for the next meeting").toBe("team");
    rerender({ view: look("lost"), running: false });
    expect(result.current.shown).toBeNull();
    act(() => { latched = result.current.latch(); });
    expect(latched, "a meeting started while the connection is lost is private").toBe("private");
  });

  it("follows the running meeting: its choice while connected; while lost, Team stays with only Private to choose", () => {
    const { result, rerender } = mount();
    expect(result.current.during, "nothing before the meeting runs").toBeNull();
    act(() => { result.current.latch(); });
    rerender({ view: look("connected", "team"), running: true });
    expect(result.current.during).toBe("team");
    act(() => result.current.change("private"));
    expect(result.current.during).toBe("private");
    act(() => result.current.change("team"));
    expect(result.current.meeting).toBe("team");
    rerender({ view: look("lost"), running: true });
    expect(result.current.during, "a Team meeting keeps its line when the connection is lost").toBe("team");
    act(() => result.current.change("private"));
    expect(result.current.meeting).toBe("private");
    expect(result.current.during, "the line goes once it is private").toBeNull();
    act(() => result.current.change("team"));
    expect(result.current.meeting, "Team cannot be chosen again without the connection").toBe("private");
    for (const view of [look("off"), look("notConnected"), null]) {
      rerender({ view, running: true });
      expect(result.current.during, JSON.stringify(view)).toBeNull();
    }
    rerender({ view: look("connected", "team"), running: false });
    expect(result.current.during, "nothing once the meeting is over").toBeNull();
  });

  it("while the connection is lost, Team is refused even when two presses come before the line is drawn again", () => {
    const { result, rerender } = mount();
    act(() => { result.current.latch(); });
    rerender({ view: look("lost"), running: true });
    act(() => {
      result.current.change("private");
      result.current.change("team");
    });
    expect(result.current.meeting).toBe("private");
  });
});
