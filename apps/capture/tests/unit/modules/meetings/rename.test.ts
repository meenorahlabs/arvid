// The Meetings module's rename calls (lib/rename.ts) over a fake `invoke`: the name is read and set through the two
// commands, in the meeting's turn; a meeting that is still running is refused without a call, also when it became held
// while this call waited; each refusal word of Rust is one answer, any other rejection is "failed"; nothing is logged.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRenamer } from "@/modules/meetings/lib/rename";
import { hold, inTurn, release, renamedTo } from "@/lib/meetingFile";

afterEach(() => { vi.restoreAllMocks(); });

const fake = (impl: (cmd: string, args?: Record<string, unknown>) => unknown = () => undefined) =>
  vi.fn(async (cmd: string, args?: Record<string, unknown>) => impl(cmd, args));

describe("rename", () => {
  it("sets the name through the command and remembers it for a later amend", async () => {
    const invoke = fake();
    const r = createRenamer({ invoke });
    expect(await r.rename("rn-a", "Kickoff")).toEqual({ ok: true });
    expect(invoke.mock.calls).toEqual([["meeting_name_set", { id: "rn-a", name: "Kickoff" }]]);
    expect(renamedTo("rn-a")).toBe("Kickoff");
  });

  it("a cleared name is remembered as cleared, not as no rename", async () => {
    const r = createRenamer({ invoke: fake() });
    await r.rename("rn-b", "  ");
    expect(renamedTo("rn-b")).toBe("");
  });

  it("a refused rename remembers nothing", async () => {
    const r = createRenamer({ invoke: fake(() => { throw "damaged"; }) });
    expect(await r.rename("rn-c", "X")).toEqual({ ok: false, reason: "damaged" });
    expect(renamedTo("rn-c")).toBeUndefined();
  });

  it("a meeting that is held is refused without a call", async () => {
    const invoke = fake();
    hold("rn-d");
    const r = createRenamer({ invoke });
    expect(await r.rename("rn-d", "X")).toEqual({ ok: false, reason: "running" });
    expect(await r.ownName("rn-d")).toEqual({ ok: false, reason: "running" });
    expect(invoke).not.toHaveBeenCalled();
    expect(renamedTo("rn-d")).toBeUndefined();
    release("rn-d");
  });

  it("is refused too when the hold came while it waited for its turn", async () => {
    const invoke = fake();
    let open!: () => void;
    void inTurn("rn-e", () => new Promise<void>((res) => { open = res; }));
    const answer = createRenamer({ invoke }).rename("rn-e", "X");
    await Promise.resolve();
    hold("rn-e");
    open();
    expect(await answer).toEqual({ ok: false, reason: "running" });
    expect(invoke).not.toHaveBeenCalled();
    release("rn-e");
  });

  it("two renames of one meeting go in the order they were made", async () => {
    const order: string[] = [];
    const invoke = fake(async (_c, a) => {
      await Promise.resolve();
      order.push(String(a?.name));
    });
    const r = createRenamer({ invoke });
    await Promise.all([r.rename("rn-f", "one"), r.rename("rn-f", "two")]);
    expect(order).toEqual(["one", "two"]);
    expect(renamedTo("rn-f")).toBe("two");
  });

  it("each refusal word of Rust is its own answer; anything else is failed", async () => {
    for (const word of ["no_details", "damaged", "newer", "bad_name", "failed"]) {
      const r = createRenamer({ invoke: fake(() => { throw word; }) });
      expect(await r.rename("rn-g", "X"), word).toEqual({ ok: false, reason: word });
    }
    for (const odd of ["wrong_window", "running", "", "something else", 42, null, undefined, new Error("boom /Users/x"), { message: "damaged" }]) {
      const r = createRenamer({ invoke: fake(() => { throw odd; }) });
      expect(await r.rename("rn-g", "X"), String(odd)).toEqual({ ok: false, reason: "failed" });
    }
  });
});

describe("ownName", () => {
  it("is the file's own name, or none", async () => {
    const invoke = fake(() => "Kickoff");
    expect(await createRenamer({ invoke }).ownName("on-a")).toEqual({ ok: true, name: "Kickoff" });
    expect(invoke.mock.calls).toEqual([["meeting_name_get", { id: "on-a" }]]);
    for (const none of [null, undefined, 5]) {
      expect(await createRenamer({ invoke: fake(() => none) }).ownName("on-b")).toEqual({ ok: true, name: null });
    }
  });

  it("answers a refusal as a reason", async () => {
    expect(await createRenamer({ invoke: fake(() => { throw "newer"; }) }).ownName("on-c")).toEqual({ ok: false, reason: "newer" });
    expect(await createRenamer({ invoke: fake(() => { throw new Error("x"); }) }).ownName("on-c")).toEqual({ ok: false, reason: "failed" });
  });
});

describe("logging", () => {
  it("logs no id, name or path, in any answer", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    for (const thrown of [undefined, "damaged", new Error("/Users/ann/Documents/Arvid/events/secret-id")]) {
      const r = createRenamer({ invoke: fake(() => { if (thrown !== undefined) throw thrown; }) });
      await r.rename("secret-id", "Secret name");
      await r.ownName("secret-id");
    }
    expect(spies.flatMap((s) => s.mock.calls)).toEqual([]);
  });
});
