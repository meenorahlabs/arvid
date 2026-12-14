// The Meetings screen's client over the seven index commands (aidxb's Contract): each method sends exactly its one
// command, with the screen's params unchanged and wrapped once in `params`; answers come back as Rust sent them;
// `index:progress` reaches the screen as `{ done, total }` only; and a rejection reaches the screen as
// `{ code, message, reason? }` (the helper's `data.reason` of `events_unreadable`): nothing else of a rejection is
// kept, so no path or text travels on. The names are the ones the Rust side registers (lib.rs's generate_handler!
// and index/commands.rs's event name, the two wire pins of aidxb's Contract).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { INDEX_COMMANDS, INDEX_PROGRESS_EVENT, createIndexClient, readIndexError } from "@/modules/meetings/lib/client";

const TAURI_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../src-tauri/src");
const ID = "weekly-with-acme_2026-11-03_130000";

function rig(answer: unknown = { ok: true }) {
  const invoke = vi.fn(async (..._args: unknown[]) => answer);
  const unlisten = vi.fn();
  let handler: ((e: { payload: unknown }) => void) | null = null;
  const listen = vi.fn(async (_event: string, h: (e: { payload: unknown }) => void) => {
    handler = h;
    return unlisten;
  });
  const client = createIndexClient({ invoke, listen });
  return { client, invoke, listen, unlisten, emit: (payload: unknown) => handler?.({ payload }) };
}

describe("the index client", () => {
  it("names exactly the seven commands and the one event", () => {
    expect(INDEX_COMMANDS).toEqual({
      status: "index_status", scan: "index_scan", rebuild: "index_rebuild", list: "index_list",
      search: "index_search", meeting: "index_meeting", lines: "index_lines",
    });
    expect(INDEX_PROGRESS_EVENT).toBe("index:progress");
  });

  it("status, scan and rebuild send their command and nothing else", async () => {
    const r = rig();
    await r.client.status();
    await r.client.scan();
    await r.client.rebuild();
    expect(r.invoke.mock.calls).toEqual([["index_status"], ["index_scan"], ["index_rebuild"]]);
  });

  it("status hands the screen the helper's whole answer, the folders that couldn't be read too", async () => {
    const answer = {
      state: "idle", meetings: 2, unreadable_meetings: 1,
      unreadable: [{ folder: "budsjett_2026-09-03_101500", code: "denied", since: 1796022300000 }],
    };
    const r = rig(answer);
    expect(await r.client.status()).toEqual(answer);
  });

  it("the queries send the screen's params unchanged, wrapped once in `params`", async () => {
    const r = rig();
    const list = { sort: "length", order: "asc", filters: { has_photos: true }, limit: 500 } as const;
    const search = { q: "pricing", filters: { kind: "upload" }, sort: "date" } as const;
    const lines = { id: ID, file: "transcript.txt", from: 2, to: 9 };
    await r.client.list(list);
    await r.client.list();
    await r.client.search(search);
    await r.client.meeting(ID);
    await r.client.lines(lines);
    expect(r.invoke.mock.calls).toEqual([
      ["index_list", { params: list }],
      ["index_list", { params: {} }],
      ["index_search", { params: search }],
      ["index_meeting", { params: { id: ID } }],
      ["index_lines", { params: lines }],
    ]);
    expect((r.invoke.mock.calls[0][1] as { params: unknown }).params).toBe(list);
    expect((r.invoke.mock.calls[2][1] as { params: unknown }).params).toBe(search);
  });

  it("answers come back as Rust sent them", async () => {
    const answer = { meetings: [], total: 0, extra: "kept" };
    const r = rig(answer);
    await expect(r.client.list()).resolves.toBe(answer);
    await expect(r.client.status()).resolves.toBe(answer);
    await expect(r.client.lines({ id: ID, file: "notes.txt" })).resolves.toBe(answer);
  });

  it("onProgress listens to index:progress once and hands on done and total only", async () => {
    const r = rig();
    const seen: unknown[] = [];
    const stop = await r.client.onProgress((p) => seen.push(p));
    expect(r.listen.mock.calls.map((c) => c[0])).toEqual(["index:progress"]);
    r.emit({ done: 1, total: 3, other: "x" });
    r.emit({ done: 3, total: 3 });
    r.emit({ done: 0, total: 0 });
    for (const bad of [null, "1/3", { done: "1", total: 3 }, { done: 1 }, { total: 3 }, { done: -1, total: 3 }, { done: 1.5, total: 3 }, { done: 4, total: 3 }]) {
      r.emit(bad);
    }
    expect(seen).toEqual([{ done: 1, total: 3 }, { done: 3, total: 3 }, { done: 0, total: 0 }]);
    stop();
    expect(r.unlisten).toHaveBeenCalledTimes(1);
  });

  it("a rejection reaches the screen as { code, message } plus the helper's reason, and nothing else", async () => {
    const r = rig();
    r.invoke.mockRejectedValueOnce({ code: -32002, message: "events_unreadable", data: { reason: "denied" } });
    await expect(r.client.scan()).rejects.toEqual({ code: -32002, message: "events_unreadable", reason: "denied" });
    r.invoke.mockRejectedValueOnce({ code: -32005, message: "unavailable" });
    const e = await r.client.search({ q: "pricing" }).catch((x: unknown) => x);
    expect(e).toEqual({ code: -32005, message: "unavailable" });
    expect(e).not.toHaveProperty("reason");
    expect(e).not.toHaveProperty("data");
  });

  describe("readIndexError", () => {
    const INTERNAL = { code: -32603, message: "internal" };
    const ROWS: Array<[string, unknown, Record<string, unknown>]> = [
      ["the helper's busy", { code: -32004, message: "busy" }, { code: -32004, message: "busy" }],
      ["Arvid's timeout", { code: -32008, message: "timeout" }, { code: -32008, message: "timeout" }],
      ["a reason that is not one of the three is left out", { code: -32002, message: "events_unreadable", data: { reason: "elsewhere" } }, { code: -32002, message: "events_unreadable" }],
      ["other data is never kept", { code: -32004, message: "busy", data: { detail: `/Users/ann/Documents/Arvid/events/${ID}` } }, { code: -32004, message: "busy" }],
      ["a string", "boom", INTERNAL],
      ["an Error", new Error("boom"), INTERNAL],
      ["null", null, INTERNAL],
      ["a code that is not a number", { code: "-32004", message: "busy" }, INTERNAL],
      ["no message", { code: -32004 }, INTERNAL],
      ["an empty message", { code: -32004, message: "" }, INTERNAL],
    ];
    for (const [name, input, want] of ROWS) {
      it(name, () => {
        const got = readIndexError(input);
        expect(got).toEqual(want);
        expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort());
      });
    }
    it("each of the three reasons is kept", () => {
      for (const reason of ["missing", "denied", "other"]) {
        expect(readIndexError({ code: -32002, message: "events_unreadable", data: { reason } })).toEqual({ code: -32002, message: "events_unreadable", reason });
      }
    });
  });

  it("the names are the ones the Rust side registers", () => {
    const lib = fs.readFileSync(path.join(TAURI_SRC, "lib.rs"), "utf8");
    for (const name of Object.values(INDEX_COMMANDS)) {
      expect(lib, name).toMatch(new RegExp(`^\\s*index::${name},\\s*$`, "m"));
    }
    const commands = fs.readFileSync(path.join(TAURI_SRC, "index", "commands.rs"), "utf8");
    expect(commands).toContain(`pub(crate) const PROGRESS_EVENT: &str = "${INDEX_PROGRESS_EVENT}";`);
  });
});
