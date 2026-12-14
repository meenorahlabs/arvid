// @vitest-environment jsdom
//
// The one-shot warning ("can't be changed after") must be REAL page text that
// persists while the user types, not a notes placeholder. A placeholder
// disappears on the first keystroke — exactly when the warning still matters,
// because the notes window closes for good the moment the transcript lands.
//
// Mutation check (verified red): move the warning back into the notes
// placeholder only, and the getByText below fails — placeholder text is an
// attribute, not a text node.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";

const submit = vi.fn(async () => true);
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/Users/x/Documents/") }));
import { UploadView } from "@/modules/capture/views/UploadView";

beforeEach(() => submit.mockClear());

describe("UploadView one-shot warning", () => {
  it("stays present after the notes field has content (not placeholder-only)", () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={vi.fn()} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], "memo.m4a", { type: "audio/mp4" });
    fireEvent.change(input, { target: { files: [file] } });

    // Type into notes — any placeholder is gone from the rendered page now.
    const notes = screen.getByLabelText("Notes") as HTMLTextAreaElement;
    fireEvent.change(notes, { target: { value: "Tore confirmed the IPN numbers." } });
    expect(notes.value).toBe("Tore confirmed the IPN numbers.");

    // The warning must still be real, rendered text.
    expect(screen.getByText(/can't be changed after/i)).toBeTruthy();
  });

  it("before a file is chosen, the footer says the item is not filed yet", () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={vi.fn()} />);
    expect(screen.getByText(/not filed yet/i)).toBeTruthy();
  });
});
