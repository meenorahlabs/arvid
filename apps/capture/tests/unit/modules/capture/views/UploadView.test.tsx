// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, act } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import type { UploadJob } from "@/modules/capture/lib/uploadJobs";

const submit = vi.fn(async () => true);
const openSettings = vi.fn();
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/Users/x/Documents/") }));
import { UploadView } from "@/modules/capture/views/UploadView";

const jobs: UploadJob[] = [
  { id: "j1", filename: "talk.m4a", folderName: "talk_x", targets: ["en"], sourceLang: "auto", status: "transcribing", progress: "transcribing", detectedLang: null, error: null },
  { id: "j2", filename: "done.m4a", folderName: "done_x", targets: ["en"], sourceLang: "auto", status: "done", progress: "done", detectedLang: "no", error: null },
];

beforeEach(() => {
  submit.mockClear();
  openSettings.mockClear();
});

describe("UploadView", () => {
  it("renders the job list with status per row", () => {
    renderInShell(<UploadView jobs={jobs} submit={submit} configured openSettings={openSettings} />);
    expect(screen.getByText("talk.m4a")).toBeTruthy();
    expect(screen.getByText(/transcribing/i)).toBeTruthy();
    expect(screen.getByText("done.m4a")).toBeTruthy();
  });

  it("Transcribe is disabled with no file chosen", () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const btn = screen.getByRole("button", { name: /transcribe/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it("choosing a file enables Transcribe; targets are always empty (this tab never translates)", async () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], "talk.m4a", { type: "audio/mp4" });
    fireEvent.change(input, { target: { files: [file] } });
    const btn = screen.getByRole("button", { name: /transcribe/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    await act(async () => { fireEvent.click(btn); });
    // MEE-146: no provenance — the 5th arg carries the meeting details.
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0]).toBe(file);
    expect(submit.mock.calls[0][1]).toEqual([]);
    expect(submit.mock.calls[0][2]).toBe("auto");
    expect(submit.mock.calls[0][3]).toBeUndefined();
    expect(submit.mock.calls[0][4]).toMatchObject({ title: "talk" });
  });

  // The Upload tab transcribes; it does not translate. No "Translate to" strip,
  // no translate-only language chips (es/fr/... — codes that exist ONLY as
  // translation targets, never as Chirp source languages), and no "none" chip
  // that only made sense as the empty-targets option.
  it("renders no translation control", () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    expect(screen.queryByText(/translate to/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /^es$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^none$/i })).toBeNull();
  });

  // ── MEE-146 document header ──────────────────────────────────────────────

  it("prefills the title from the filename (extension stripped); the typed value wins when edited", async () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], "my.recording.wav", { type: "audio/wav" });
    fireEvent.change(input, { target: { files: [file] } });
    const titleField = screen.getByLabelText("Title") as HTMLInputElement;
    expect(titleField.value).toBe("my.recording");

    fireEvent.change(titleField, { target: { value: "Sales sync with Globex" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    expect(submit.mock.calls[0][4]).toMatchObject({ title: "Sales sync with Globex" });
  });

  it("derives startedAt from the file's mtime via the editable date field", async () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const lastModified = new Date(2026, 7, 17, 15, 38, 45).getTime();
    const file = new File([new Uint8Array([1])], "memo.m4a", { type: "audio/mp4", lastModified });
    fireEvent.change(input, { target: { files: [file] } });
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-08-17 15:38");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    // mtime, truncated to the prefilled minute — NOT the upload date.
    expect(submit.mock.calls[0][4]).toMatchObject({
      startedAt: new Date(2026, 7, 17, 15, 38).toISOString(),
    });
  });

  it("an edited date field wins over the mtime", async () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], "memo.m4a", { type: "audio/mp4", lastModified: Date.now() });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-08-01" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    expect(submit.mock.calls[0][4]).toMatchObject({
      startedAt: new Date(2026, 7, 1).toISOString(),
    });
  });

  it("participants, topic and notes typed into the header are carried into submit", async () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], "memo.m4a", { type: "audio/mp4" });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText("Participants"), { target: { value: "Kari Nordmann" } });
    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "IPN grant" } });
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Acme, Globex." } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    expect(submit.mock.calls[0][4]).toMatchObject({
      participants: "Kari Nordmann", topic: "IPN grant", notes: "Acme, Globex.",
    });
  });

  it("submit clears the header form for the next upload", async () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1])], "memo.m4a", { type: "audio/mp4" });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "one-shot" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("");
    expect((screen.getByRole("button", { name: /transcribe/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("without server settings Transcribe stays disabled and a Settings button opens them (MEE-207)", () => {
    renderInShell(<UploadView jobs={[]} submit={submit} configured={false} openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([1])], "talk.m4a")] } });
    expect((screen.getByRole("button", { name: /transcribe/i }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /settings/i }));
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it("keeps the form when nothing was saved, clears it when the recording is on disk", async () => {
    submit.mockResolvedValueOnce(false);
    renderInShell(<UploadView jobs={[]} submit={submit} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([1])], "talk.m4a")] } });
    fireEvent.change(screen.getByLabelText(/notes/i), { target: { value: "keep me" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    expect((screen.getByLabelText(/notes/i) as HTMLTextAreaElement).value).toBe("keep me");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    expect((screen.getByLabelText(/notes/i) as HTMLTextAreaElement).value).toBe("");
  });

  it("the sending lock disables Transcribe and blocks a second submit while one is in flight", async () => {
    const stuck = vi.fn(() => new Promise<boolean>(() => {})); // never resolves
    renderInShell(<UploadView jobs={[]} submit={stuck} configured openSettings={openSettings} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([1])], "talk.m4a")] } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /transcribe/i })); });
    const btn = screen.getByRole("button", { name: /sending/i }) as HTMLButtonElement;
    expect(btn.textContent).toMatch(/sending/i);
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it("a failed row with a named reason shows that reason's plain line alone, not raw error text", () => {
    const failed: UploadJob[] = [{ id: "x", filename: "a.m4a", folderName: "a", targets: [], sourceLang: "auto",
      status: "failed", progress: "failed", detectedLang: null, error: "Error: job status failed (401)", reason: "unauthorized" }];
    renderInShell(<UploadView jobs={failed} submit={submit} configured openSettings={openSettings} />);
    expect(screen.getByText("The upload was refused — check the setup in Settings")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\(401\)|token|failed:/);
  });

  it("a failed row without a reason says failed — try again, never the error's text", () => {
    const failed: UploadJob[] = [{ id: "y", filename: "b.m4a", folderName: "b", targets: [], sourceLang: "auto",
      status: "failed", progress: "failed", detectedLang: null, error: "TypeError: SENTINEL fetch failed", reason: undefined }];
    renderInShell(<UploadView jobs={failed} submit={submit} configured openSettings={openSettings} />);
    expect(screen.getByText("Failed — try again")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/SENTINEL|TypeError|failed:/);
  });
});
