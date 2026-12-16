// The "Add a recording" page for tests: the real draft hook and the real page over the fakes of addFakes. What the
// window would read from a file is given by its name.
import { act, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { useAddDraft } from "@/modules/capture/hooks/useAddDraft";
import { useMyLanguages } from "@/modules/capture/hooks/useMyLanguages";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { shownButtons } from "@/modules/capture/lib/myLanguages";
import { AddFileView } from "@/modules/capture/views/AddFileView";
import { MADE, NB, NOW, fakeAdded } from "./addFakes";
import { renderInShell, stubShell } from "./renderInShell";
import type { ShellServices } from "@/shell/services";

export * from "./addFakes";
export interface Facts { seconds?: number | null | "unreadable"; date?: { date: Date; how: string }; taken?: Date | null; opens?: boolean }

/** `usual` is what the person speaks, null when nobody has said it yet. `again` opens Arvid again over what is saved. */
export function mountAddPage({ facts = {}, lang = "en", usual = "en", again = false, account }: { facts?: Record<string, Facts>; lang?: "en" | "nb"; usual?: string | null; again?: boolean; account?: ShellServices["account"] } = {}) {
  if (!again) {
    for (const key of ["yourLang", "theirLang", "myLang", "langs"]) localStorage.removeItem(`arvid-capture.${key}`);
    if (usual !== null) localStorage.setItem("arvid-capture.yourLang", usual);
  }
  const added = fakeAdded();
  let urls = 0;
  let pictures = 0;
  const released: string[] = [];
  const opened: string[] = [];
  const deps = {
    seconds: async (f: File) => (facts[f.name] && "seconds" in facts[f.name] ? facts[f.name].seconds : 2861),
    date: async (f: File) => facts[f.name]?.date ?? { date: MADE, how: "inside" },
    photoTime: async (f: File) => facts[f.name]?.taken ?? null,
    picture: async (f: File) => (facts[f.name]?.opens === false ? { ok: false, why: "cant_open" } : { ok: true, bytes: new Uint8Array([++pictures]), mime: "image/jpeg" }),
    url: () => `blob:${++urls}`, release: (u: string) => { released.push(u); }, now: () => NOW,
  };
  let leave: (away: boolean) => void = () => {};
  function Harness() {
    const my = useMyLanguages(null);
    const draft = useAddDraft({ added, usualLang: my.usual, onLanguageUsed: (code: string) => my.used([code]), deps } as never);
    const [away, setAway] = useState(false);
    leave = setAway;
    return (
      <>
        <output data-testid="waiting">{draft.waiting ?? "nothing"}</output>
        {away ? <p>elsewhere</p> : (
          <AddFileView draft={draft} added={added as never} buttons={shownButtons(my.mine, APP_LANGUAGES, draft.language)}
            onLanguage={(code) => { my.choose("added", code, [my.yourLang], APP_LANGUAGES); draft.set({ language: code }); }}
            onBack={() => setAway(true)} onAdded={(f) => opened.push(f)} onOpen={(f) => opened.push(f)} />
        )}
      </>
    );
  }
  renderInShell(<Harness />, { shell: stubShell({ ...(lang === "nb" ? { t: NB, locale: "nb" as const } : {}), ...(account ? { account } : {}) }) });
  return { added, released, opened, away: (v: boolean) => act(() => leave(v)) };
}

export const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
export async function choose(files: File[], pick: "all" | "sound" | "photos" = "all"): Promise<void> {
  await act(async () => { fireEvent.change(document.querySelector(`input[data-pick="${pick}"]`)!, { target: { files } }); });
  await settle();
}
export const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
export const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
export const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
export const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(button(name)); }); await settle(); };
export const page = () => document.body.textContent ?? "";
export const when = () => button(/^Date and time/).getAttribute("aria-label");
