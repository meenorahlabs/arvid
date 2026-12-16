// @vitest-environment jsdom
// An update restarts Arvid, so it waits while something is not added yet.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { makeT } from "@/shell/services";
import { UpdateLine } from "@/shell/update/UpdateLine";

afterEach(cleanup);

it("the Update button is off and says what to do first", () => {
  const props = { state: { phase: "available", version: "0.2.1", notes: null } as never, t: makeT("en"), onApply: vi.fn() };
  const { rerender } = render(<UpdateLine {...props} busy={false} unsaved />);
  expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
  expect(document.body.textContent).toContain("Add or discard the recording first.");
  rerender(<UpdateLine {...props} busy={false} unsaved={false} />);
  expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(false);
  rerender(<UpdateLine {...props} busy unsaved />);
  expect(document.body.textContent).toContain("Finish the meeting first");
});
