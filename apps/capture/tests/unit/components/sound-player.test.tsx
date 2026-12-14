// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SoundPlayer } from "@/components/blocks/sound-player";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const words = { play: "Play", pause: "Pause", place: "Place", noLength: "-" };
const page = () => document.body.textContent ?? "";

it("the player shows the place it plays from after it has been off", async () => {
  const p = (off: boolean) => <SoundPlayer src="blob:1" title="x" seconds={100} words={words} off={off} />;
  const { rerender } = render(p(false));
  fireEvent.change(screen.getByRole("slider"), { target: { value: "42" } });
  expect(page()).toContain("0:42 / 1:40");
  rerender(p(true));
  rerender(p(false));
  expect(document.querySelector("audio")!.currentTime).toBe(42);
  expect(page()).toContain("0:42 / 1:40");
});

it("a player that is off has a dead button, and its key does nothing", () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const control = { current: null as { toggle: () => void } | null };
  render(<SoundPlayer src="blob:1" title="x" seconds={100} words={words} off control={control} />);
  expect((screen.getByRole("button", { name: "Play" }) as HTMLButtonElement).disabled).toBe(true);
  control.current!.toggle();
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
});

it("a new sound starts at 0:00", async () => {
  const p = (src: string) => <SoundPlayer src={src} title="x" seconds={100} words={words} />;
  const { rerender } = render(p("blob:1"));
  fireEvent.change(screen.getByRole("slider"), { target: { value: "42" } });
  rerender(p("blob:2"));
  expect(page()).toContain("0:00 / 1:40");
});
