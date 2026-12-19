// One turn per meeting file: jobs on one meeting run in order, a failed job does not stop the next, a meeting that
// is held (running) says so, and a rename made afterwards is remembered as a name, or as a cleared name (kept in
// memory only). Ids here are made up and unique per test, as the module's state lives for the whole run.
import { describe, expect, it } from "vitest";
import { hold, inTurn, isHeld, release, renamedTo, setRenamed, setVisibility, visibilityTo } from "@/lib/meetingFile";

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  return { opened, open };
};

describe("inTurn", () => {
  it("runs the jobs of one meeting in the order they were asked, each after the one before has settled", async () => {
    const log: string[] = [];
    const g = gate();
    const a = inTurn("turn-a", async () => { log.push("a start"); await g.opened; log.push("a end"); return 1; });
    const b = inTurn("turn-a", async () => { log.push("b"); return 2; });
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["a start"]);
    g.open();
    expect(await Promise.all([a, b])).toEqual([1, 2]);
    expect(log).toEqual(["a start", "a end", "b"]);
  });

  it("a failed job rejects for its caller and does not stop the next", async () => {
    const a = inTurn("turn-b", async () => { throw new Error("no"); });
    const b = inTurn("turn-b", async () => "next");
    await expect(a).rejects.toThrow("no");
    await expect(b).resolves.toBe("next");
  });

  it("another meeting does not wait", async () => {
    const g = gate();
    void inTurn("turn-c1", () => g.opened);
    await expect(inTurn("turn-c2", async () => "free")).resolves.toBe("free");
    g.open();
  });
});

describe("hold", () => {
  it("holds until released, per meeting", () => {
    expect(isHeld("held-a")).toBe(false);
    hold("held-a");
    expect(isHeld("held-a")).toBe(true);
    expect(isHeld("held-b")).toBe(false);
    release("held-a");
    expect(isHeld("held-a")).toBe(false);
  });
});

describe("renamed", () => {
  it("tells a cleared name from no rename", () => {
    expect(renamedTo("ren-a")).toBeUndefined();
    setRenamed("ren-a", "New");
    expect(renamedTo("ren-a")).toBe("New");
    setRenamed("ren-a", "");
    expect(renamedTo("ren-a")).toBe("");
    expect(renamedTo("ren-b")).toBeUndefined();
  });
});

describe("a visibility set afterwards", () => {
  it("is remembered per meeting, the last one set winning, and nothing for a meeting never set", () => {
    expect(visibilityTo("vis-a")).toBeUndefined();
    setVisibility("vis-a", "team");
    expect(visibilityTo("vis-a")).toBe("team");
    setVisibility("vis-a", "private");
    expect(visibilityTo("vis-a")).toBe("private");
    expect(visibilityTo("vis-b")).toBeUndefined();
  });
});
