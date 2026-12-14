// The language buttons for tests, on either page: a row by its name, its buttons, Other… and what it finds.
import { act, fireEvent, screen, within } from "@testing-library/react";

export const row = (name: string) => screen.getByRole("group", { name });
const buttonsOf = (name: string) => within(row(name)).getAllByRole("button") as HTMLButtonElement[];
/** The languages that have a button in the row, as they stand. */
export const langButtons = (name: string) => buttonsOf(name).slice(0, -1).map((b) => b.textContent);
export const pressed = (name: string) => buttonsOf(name).filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent);
export const pressLang = (name: string, language: string) => fireEvent.click(within(row(name)).getByRole("button", { name: language }));
export const other = (name: string) => buttonsOf(name).at(-1)!;
export const langField = () => screen.queryByRole("combobox", { name: /^(Type a language|Skriv et språk)$/ }) as HTMLInputElement | null;
export const hits = () => within(screen.queryByRole("listbox") ?? document.createElement("ul")).queryAllByRole("option").map((o) => o.textContent);

/** Opens Other… in the row and types. */
export function typeLang(name: string, text: string): void {
  if (!langField()) fireEvent.click(other(name));
  fireEvent.change(langField()!, { target: { value: text } });
}
/** Finds a language in the row's Other… and presses the hit. */
export function findLang(name: string, language: string): void {
  typeLang(name, language);
  fireEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: language }));
}

/** What the window says the computer is set to. */
export const computerSpeaks = (...languages: string[]) => Object.defineProperty(navigator, "languages", { configurable: true, get: () => languages });
export const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
