// A key press the way a browser does it, for tests about where the press ends up. jsdom sends the keydown and nothing more.
// A browser goes on: unless the keydown was used up, the press goes to whatever has the cursor BY THEN, and an Enter or a
// space there presses a button. Held down, it all happens again, marked as a repeat.
import { fireEvent } from "@testing-library/react";

export interface Press { metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean; keyCode?: number }

const withCursor = () => document.activeElement ?? document.body;

export function pressKey(key: string, { held = 0, ...how }: Press & { held?: number } = {}): void {
  for (let i = 0; i <= held; i += 1) {
    const goesOn = fireEvent.keyDown(withCursor(), { key, repeat: i > 0, keyCode: key === "Enter" ? 13 : 0, ...how });
    if (!goesOn || how.metaKey || how.ctrlKey || (key !== "Enter" && key !== " ")) continue;
    const now = withCursor();
    if (fireEvent.keyPress(now, { key, charCode: key === "Enter" ? 13 : 32 }) && now instanceof HTMLButtonElement && !now.disabled) fireEvent.click(now);
  }
  fireEvent.keyUp(withCursor(), { key });
}
