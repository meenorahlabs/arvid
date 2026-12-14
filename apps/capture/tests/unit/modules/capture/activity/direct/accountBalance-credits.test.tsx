/* @vitest-environment jsdom */
// The holder of an account meeting's figures keeps the creation answer's
// `credits` block beside today's minutes and photos, and counts the meeting's
// photos for it: each photos left a described photo's answer gives is the
// newest seen (lower: photos taken; higher: photos a raise added). The refusal
// photos_used sets today's photos to 0 and leaves the count alone; on a
// credits meeting it also moves the figure to the minus limit (the meeting
// server refused because the balance reached it). Without a valid block the
// figures are exactly today's, with no credits key.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetAccountBalanceForTests, getBalance, notePhotosLeft, notePhotosRefused, readCreateAnswer, subscribeBalance,
} from "@/modules/capture/activity/direct/accountBalance";

const ID = "m-0123456789abcdef0123456789abcdef";
const OTHER = "m-fedcba9876543210fedcba9876543210";
const AT = Date.UTC(2026, 10, 26, 9, 0, 0);
const MIN = 60_000;
const CREDITS = { left: 2170, minute: 10, photo: 10, limit: 600 };
const ANSWER = { id: ID, hours: { balance_min: 277, warning: false }, photos: { left: 277 }, credits: CREDITS };
const TODAY = { id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 } };

beforeEach(() => { _resetAccountBalanceForTests(); });

describe("readCreateAnswer with a credits block", () => {
  it("keeps the block and starts the photo count at the answer's photos left", () => {
    readCreateAnswer(ANSWER, AT);
    expect(getBalance()).toEqual({
      eventId: ID, balanceMin: 277, at: AT, photos: 277,
      credits: { left: 2170, minute: 10, photo: 10, limit: 600, photosAtStart: 277, photosSeen: 277, shift: 0 },
    });
  });

  it("a block below 0 and a never-paid account's limit 0 are kept as they are", () => {
    readCreateAnswer({ ...ANSWER, credits: { ...CREDITS, left: -120 } }, AT);
    expect(getBalance()?.credits).toMatchObject({ left: -120, limit: 600 });
    readCreateAnswer({ ...ANSWER, photos: { left: 1 }, credits: { ...CREDITS, left: 10, limit: 0 } }, AT);
    expect(getBalance()?.credits).toEqual({ left: 10, minute: 10, photo: 10, limit: 0, photosAtStart: 1, photosSeen: 1, shift: 0 });
  });

  it("an odd block is left out and the figures are exactly today's", () => {
    for (const credits of [{ ...CREDITS, minute: 0 }, { ...CREDITS, left: "2170" }, { ...CREDITS, extra: 1 }, null, [1, 2, 3, 4]]) {
      readCreateAnswer({ ...ANSWER, credits }, AT);
      expect(getBalance(), JSON.stringify(credits)).toEqual({ eventId: ID, balanceMin: 277, at: AT, photos: 277 });
      expect("credits" in getBalance()!, JSON.stringify(credits)).toBe(false);
    }
  });

  it("no block: exactly today's figures, with no credits key", () => {
    readCreateAnswer(TODAY, AT);
    expect(getBalance()).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 80 });
    expect("credits" in getBalance()!).toBe(false);
  });

  it("a block never makes figures of an answer that has none: no hours or no photos is still no figures", () => {
    readCreateAnswer({ id: ID, photos: { left: 80 }, credits: CREDITS }, AT);
    expect(getBalance()).toBeNull();
    readCreateAnswer({ id: ID, hours: { balance_min: 142, warning: false }, credits: CREDITS }, AT);
    expect(getBalance()).toBeNull();
  });
});

describe("the photo count", () => {
  it("each described photo's photos left is the newest seen; today's photos follow it too", () => {
    readCreateAnswer(ANSWER, AT);
    notePhotosLeft(ID, 276);
    notePhotosLeft(ID, 274);
    expect(getBalance()).toMatchObject({ photos: 274, credits: { photosAtStart: 277, photosSeen: 274 } });
  });

  it("a raise (a pack bought during the meeting) is a higher photos left, kept as it is", () => {
    readCreateAnswer(ANSWER, AT);
    notePhotosLeft(ID, 275);
    notePhotosLeft(ID, 475);
    expect(getBalance()?.credits).toMatchObject({ photosAtStart: 277, photosSeen: 475 });
  });

  it("an answer equal to today's photos but new to the count is still taken (after a refusal set photos to 0)", () => {
    readCreateAnswer({ ...ANSWER, photos: { left: 3 } }, AT);
    notePhotosRefused(ID, AT);
    notePhotosLeft(ID, 0);
    expect(getBalance()).toMatchObject({ photos: 0, credits: { photosAtStart: 3, photosSeen: 0 } });
  });

  it("another event's answer or refusal, no event, and an odd photos left change nothing", () => {
    readCreateAnswer(ANSWER, AT);
    notePhotosLeft(OTHER, 5);
    notePhotosLeft(null, 5);
    notePhotosRefused(OTHER, AT);
    notePhotosRefused(null, AT);
    for (const odd of [-1, 2.5, Number.NaN, 1_000_000_001]) notePhotosLeft(ID, odd);
    expect(getBalance()).toEqual({
      eventId: ID, balanceMin: 277, at: AT, photos: 277,
      credits: { ...CREDITS, photosAtStart: 277, photosSeen: 277, shift: 0 },
    });
  });

  it("a new creation answer starts a fresh count", () => {
    readCreateAnswer(ANSWER, AT);
    notePhotosLeft(ID, 200);
    notePhotosRefused(ID, AT + 600 * MIN);
    readCreateAnswer({ ...ANSWER, id: OTHER, photos: { left: 90 } }, AT);
    expect(getBalance()?.credits).toMatchObject({ photosAtStart: 90, photosSeen: 90, shift: 0 });
  });
});

describe("the refusal photos_used", () => {
  // 25 credits at the start, 62 photos left ((25 + 600) / 10); one photo taken,
  // two minutes run: the running figure is 25 − 20 − 10 = −5.
  const NEAR = { ...ANSWER, photos: { left: 62 }, credits: { ...CREDITS, left: 25 } };

  it("today's photos 0, the count where the answers left it, and the figure moved to −600 (shift −595)", () => {
    readCreateAnswer(NEAR, AT);
    notePhotosLeft(ID, 61);
    notePhotosRefused(ID, AT + 2 * MIN);
    expect(getBalance()).toMatchObject({ photos: 0, credits: { photosAtStart: 62, photosSeen: 61, shift: -595 } });
  });

  it("a second refusal at the limit moves nothing and tells nobody", () => {
    readCreateAnswer(NEAR, AT);
    notePhotosLeft(ID, 61);
    notePhotosRefused(ID, AT + 2 * MIN);
    const heard = vi.fn();
    const off = subscribeBalance(heard);
    notePhotosRefused(ID, AT + 3 * MIN);
    off();
    expect(getBalance()?.credits?.shift).toBe(-595);
    expect(heard).not.toHaveBeenCalled();
  });

  it("a figure already at or below the limit is never raised by a refusal", () => {
    readCreateAnswer({ ...NEAR, credits: { ...CREDITS, left: 10 } }, AT);
    notePhotosRefused(ID, AT + 61 * MIN);
    expect(getBalance()?.credits?.shift).toBe(0);
    notePhotosRefused(ID, AT + 90 * MIN);
    expect(getBalance()?.credits?.shift).toBe(0);
  });

  it("a never-paid account (limit 0): the figure moves to 0", () => {
    readCreateAnswer({ ...ANSWER, photos: { left: 3 }, credits: { ...CREDITS, left: 30, limit: 0 } }, AT);
    notePhotosRefused(ID, AT + MIN);
    expect(getBalance()?.credits).toMatchObject({ shift: -20, photosSeen: 3 });
  });

  it("after the refusal, a raise's answer is counted from the last answer", () => {
    readCreateAnswer(NEAR, AT);
    notePhotosLeft(ID, 61);
    notePhotosRefused(ID, AT + 2 * MIN);
    notePhotosLeft(ID, 260);
    expect(getBalance()).toMatchObject({ photos: 260, credits: { photosAtStart: 62, photosSeen: 260, shift: -595 } });
  });

  it("without a block the refusal is today's: photos 0, and no credits key appears", () => {
    readCreateAnswer(TODAY, AT);
    notePhotosRefused(ID, AT + MIN);
    expect(getBalance()).toEqual({ eventId: ID, balanceMin: 142, at: AT, photos: 0 });
  });

  it("subscribers hear a change only: the same photos left twice, or a second refusal, tells nobody", () => {
    readCreateAnswer(ANSWER, AT);
    const heard = vi.fn();
    const off = subscribeBalance(heard);
    notePhotosLeft(ID, 270);
    notePhotosLeft(ID, 270);
    notePhotosRefused(ID, AT);
    notePhotosRefused(ID, AT);
    off();
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
