// More of "Try again, and never paying twice": a file held for a moment by another program, a copy given up, an account
// left, and the places where a mutation once stayed green.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetVisionLatch } from "@/modules/capture/lib/visionApi";
import { FOLDER, World, photos, until } from "../../../../helpers/addedWorld";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn(async () => { throw new Error("the real http plugin was called"); }) }));

let w: World;
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 7, 9, 0, 0) }); resetVisionLatch(); w = new World(); });
afterEach(() => { vi.useRealTimers(); expect(w.platform.refused).toEqual([]); });

/** Adds a file with two photos and closes Arvid the first time `step` comes to `when`; then opens it again. */
async function closedAt(step: string, when: "before" | "after"): Promise<void> {
  let hit = false;
  w.platform.onStep = (s, at) => { if (!hit && s === step && at === when) { hit = true; w.close(); } };
  await w.add({ photos: photos(2) });
  await until(() => hit, `${step} ${when}`);
  await vi.advanceTimersByTimeAsync(1000);
  w.platform.onStep = () => {};
  w.files = w.open();
}

it("a file given up before go lets its copy go too, once the platform says it failed", async () => {
  await closedAt("put", "after");
  expect(await w.again()).toEqual({ at: "done", summary: true });
  expect(w.platform.events.map((e) => e.saved)).toEqual([true, true]);
});

for (const [what, held, skip] of [
  ["the mark", /^rename \S+\/arvid-account\.json\.tmp /, 0], ["the mark, later", /^rename \S+\/arvid-account\.json\.tmp /, 2],
  ["the details", /^rename \S+\/meeting\.json\.tmp /, 1], ["the photos' lines", /^rename \S+\/visual\.txt\.tmp /, 0],
  ["the summary", /^rename \S+\/summary_no\.txt\.tmp /, 0], ["the transcript", /^rename \S+\/transcript\.txt\.tmp /, 0],
] as Array<[string, RegExp, number]>) {
  it(`${what}, held by another program for a moment, is written anyway, and the file goes on`, async () => {
    w.docs.refuse(held, 2, skip);
    await w.add({ photos: photos(1) });
    expect(await w.ended()).toEqual({ at: "done", summary: true });
    expect(w.platform.paidFor("file")).toHaveLength(1);
    expect(w.docs.text(FOLDER, "visual.txt")).toContain("Text of");
  });
}

it("go refused while the platform says the file works: it is followed, never called unpaid", async () => {
  w.platform.faults.go = ["lost", 409];
  await w.add();
  expect(await w.ended()).toEqual({ at: "done", summary: true });
  expect(w.platform.paidFor("file")).toHaveLength(1);
});

it("a file let go on an account this computer has left is never called unpaid", async () => {
  await closedAt("state", "after");
  w.platform.faults.state = [404];
  w.platform.refuse = ["files_not_offered"];
  expect((await w.again() as { why: string }).why).toBe("unsure");
});

it("the photos' lines can't be read for a moment: no description that was paid for is lost", async () => {
  // Read once per photo: the second time another program holds it.
  w.docs.refuse(/^read \S+\/visual\.txt$/, 1, 1);
  await w.add({ photos: photos(3) });
  expect(await w.ended()).toEqual({ at: "done", summary: true });
  const lines = w.docs.text(FOLDER, "visual.txt")!;
  for (const n of [1, 2, 3]) expect(lines, `photo ${n}`).toContain(`photo_0${n}.jpg: Text of `);
  expect(lines.trimEnd().split("\n")).toHaveLength(3);
});

it("an event this account does not know, then a refusal that says what to do: told as it is, with its numbers", async () => {
  await closedAt("state", "after");
  w.platform.faults.state = [404];
  w.platform.refuse = ["file_credits"];
  expect(await w.again()).toEqual({ at: "stopped", why: "credits", needs: 396, has: 120, again: true });
});

it("an event this account does not know, then a refusal that says \"not paid\": unsure", async () => {
  await closedAt("state", "after");
  w.platform.faults.state = [404];
  w.platform.refuse = ["language_not_offered"];
  expect(await w.again()).toEqual({ at: "stopped", why: "unsure", again: true });
});

it("an event this account does not know, and the new mark can't be written: unsure, not \"not paid\"", async () => {
  await closedAt("state", "after");
  w.platform.events = [];
  w.docs.refuse(/^rename \S+\/arvid-account\.json\.tmp /, 50);
  expect(await w.again()).toEqual({ at: "stopped", why: "unsure", again: true });
});

it("a photos' lines file that stays unreadable is never replaced, and the file stops where it can be tried again", async () => {
  w.docs.refuse(/^read \S+\/visual\.txt$/, 100);
  await w.add({ photos: photos(2) });
  const before = w.docs.text(FOLDER, "visual.txt");
  expect(await w.ended()).toEqual({ at: "stopped", why: "unsure", again: true });
  expect(w.docs.text(FOLDER, "visual.txt")).toBe(before);
});

it("a finished meeting whose transcript can't be read right now is not offered Try again", async () => {
  await w.add();
  await w.ended();
  w.files = w.open();
  w.docs.refuse(/^read \S+\/transcript\.txt$/, 1);
  let seen: unknown = "no answer";
  void w.files.look(FOLDER).then((s) => { seen = s; });
  await vi.advanceTimersByTimeAsync(1000);
  expect(seen).toBeNull();
});

it("a photo sent before Arvid was closed is not counted in the new create", async () => {
  await closedAt("describe", "after");
  await w.again();
  expect(w.platform.creates.map((c) => (c.file as { photos: number }).photos)).toEqual([2, 1]);
});
it("after giving up, the new create waits for the platform's word that the old event failed", async () => {
  await closedAt("put", "after");
  const from = w.platform.log.length;
  await w.again();
  const log = w.platform.log.slice(from);
  const between = log.slice(log.indexOf("end") + 1, log.indexOf("create"));
  expect(between.filter((s) => s === "state")).toHaveLength(3);
});
it("an event that is gone after go is never called unpaid", async () => {
  w.platform.faults.state = [404];
  await w.add();
  expect(await w.ended()).toEqual({ at: "stopped", why: "unsure", again: true });
  expect(w.platform.count("create")).toBe(1);
});
it("a platform that gives too little time twice stops the file, and holds nothing", async () => {
  w.platform.goS = 300;
  await w.add();
  expect(await w.ended()).toEqual({ at: "stopped", why: "failed", again: true });
  expect([w.platform.count("create"), w.platform.count("put"), w.platform.holding()]).toEqual([2, 0, 0]);
});
