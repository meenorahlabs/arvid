// @vitest-environment jsdom
// The Team / Private line: who sees the meeting, with the pressed choice and one plain sentence for it. Drawn only
// when there is a choice to show (team meetings connected); a press says which.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { makeT } from "@/shell/services";
import { TeamLine } from "@/modules/capture/views/team-line";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";

afterEach(cleanup);

describe("the Team / Private line", () => {
  it("says who sees the meeting, with the pressed choice and its sentence, and a press says which", () => {
    const onChange = vi.fn();
    const { rerender } = renderInShell(<TeamLine value="team" onChange={onChange} />);
    const line = screen.getByRole("group", { name: "Who sees this meeting" });
    expect(within(line).getByRole("button", { name: "Team" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(line).getByRole("button", { name: "Private" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("Your colleagues can read it after the meeting.")).toBeTruthy();
    fireEvent.click(within(line).getByRole("button", { name: "Private" }));
    expect(onChange).toHaveBeenLastCalledWith("private");
    rerender(<TeamLine value="private" onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Private" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Only you can read it. It stays on this computer.")).toBeTruthy();
    expect(screen.queryByText("Your colleagues can read it after the meeting.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Team" }));
    expect(onChange).toHaveBeenLastCalledWith("team");
  });

  it("reads in Norwegian", () => {
    renderInShell(<TeamLine value="private" onChange={() => {}} />, { shell: stubShell({ t: makeT("nb"), locale: "nb" }) });
    const line = screen.getByRole("group", { name: "Hvem ser dette møtet" });
    expect(within(line).getByRole("button", { name: "Privat" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(line).getByRole("button", { name: "Team" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("Bare du kan lese det. Det blir liggende på denne datamaskinen.")).toBeTruthy();
  });

  it("draws nothing without a choice, so nothing shows unless team meetings are connected", () => {
    const { container } = renderInShell(<TeamLine value={null} onChange={() => {}} />);
    expect(container.textContent).toBe("");
  });
});
