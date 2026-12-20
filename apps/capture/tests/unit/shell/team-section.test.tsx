// @vitest-environment jsdom
// Settings' Team meetings part: drawn only from what Rust answers. Off shows nothing; each state has its one action;
// the confirm screen shows the storage name and how new meetings start, and saves only on Continue; Connection lost
// shows its quiet line; Disconnect asks first while take backs wait. The Tauri modules are mocked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fakes = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(async () => () => {}), writeText: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fakes.invoke }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: fakes.writeText }));
vi.mock("@tauri-apps/api/event", () => ({ listen: fakes.listen }));

import { makeT } from "@/shell/i18n";
import { TeamSection } from "@/shell/team/TeamSection";
import { useTeam, type Team, type TeamArea, type TeamView } from "@/shell/team/useTeam";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const t = makeT("en");
const ZERO = "00000000-0000-0000-0000-000000000000";
const OFF: TeamView = { state: "off", action: null, account: null, storage: null, line: null, problem: null, newMeetings: null, canDisconnect: false };
const NOT_CONNECTED: TeamView = { ...OFF, state: "notConnected", action: "connect" };
const AFTER_CONTINUE: TeamView = { ...OFF, state: "notConnected", action: "signIn", storage: "acmearvidmeetings", canDisconnect: true };
const CONNECTED: TeamView = { ...OFF, state: "connected", account: "kari@example.com", storage: "acmearvidmeetings", newMeetings: "team", canDisconnect: true };
const LOST: TeamView = { ...CONNECTED, state: "lost", newMeetings: null };
const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);
const TEAM_JSON = `{"team":{"account":"acmearvidmeetings","clientId":"${ZERO}","container":"meetings","newMeetings":"team","tenantId":"${ZERO}","vendor":"azure"}}`;
const LINK = `arvid://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId=${ZERO}&clientId=${ZERO}&newMeetings=team`;
const LINK_READ = { text: TEAM_JSON, preview: { storage: "acmearvidmeetings", newMeetings: "team" as const, otherDirectory: false } };
const OTHER = LINK.replace("acmearvidmeetings", "othermeetings");

function team(view: TeamView | null, over: Partial<Team> = {}): Team {
  return {
    view,
    save: vi.fn(async () => {}),
    signIn: vi.fn(async () => {}),
    cancel: vi.fn(),
    disconnect: vi.fn(async () => ({ waiting: null, done: true })),
    area: null,
    checkLink: vi.fn(async () => LINK_READ),
    copyLink: vi.fn(async () => true),
    arrived: null,
    clearArrived: vi.fn(),
    ...over,
  };
}

const FIELD = "Paste the link from your IT person";

async function pasteLink(text: string, box = FIELD, button = "Connect") {
  fireEvent.change(screen.getByRole("textbox", { name: box }), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: button }));
  });
}

describe("the team part", () => {
  it("shows nothing while team meetings are off or Rust has not answered", () => {
    for (const view of [null, OFF]) {
      const { container } = render(<TeamSection t={t} team={team(view)} />);
      expect(container.textContent).toBe("");
      cleanup();
    }
  });

  it("offers one field with its label and Connect when not connected, and Disconnect… after it while a broken file is in place or a team sign-in is held", () => {
    render(<TeamSection t={t} team={team(NOT_CONNECTED)} />);
    expect(screen.queryByText("Team meetings"), "no title of its own: the section's heading names it").toBeNull();
    expect(screen.getByText("Share meetings with your team in your company's storage. Your IT person sends you a link.")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: FIELD })).toBeTruthy();
    expect(buttons()).toEqual(["Connect"]);
    cleanup();
    const held: TeamView[] = [{ ...NOT_CONNECTED, problem: "team.json: no account", canDisconnect: true }, { ...NOT_CONNECTED, canDisconnect: true }];
    for (const view of held) {
      render(<TeamSection t={t} team={team(view)} />);
      const what = String(view.problem);
      if (view.problem) expect(screen.getByText(view.problem)).toBeTruthy();
      expect(buttons(), what).toEqual(["Connect", "Disconnect…"]);
      const field = screen.getByRole("textbox", { name: FIELD });
      const out = screen.getByRole("button", { name: "Disconnect…" });
      expect(field.compareDocumentPosition(out) & Node.DOCUMENT_POSITION_FOLLOWING, `${what}: the field comes before the row with Disconnect…`).toBeTruthy();
      cleanup();
    }
  });

  it("names the field by a visible label above it, with no hint text inside, in English and Norwegian", () => {
    for (const [lang, words] of [["en", FIELD], ["nb", "Lim inn lenken fra IT-ansvarlig"]] as const) {
      render(<TeamSection t={makeT(lang)} team={team(NOT_CONNECTED)} />);
      const field = screen.getByRole("textbox", { name: words }) as HTMLInputElement;
      const label = screen.getByText(words);
      expect(label.tagName, lang).toBe("LABEL");
      expect(label.className, `${lang}: the label is seen, not hidden from the eye`).not.toMatch(/sr-only|hidden|invisible/);
      expect(label.contains(field) || (field.id !== "" && (label as HTMLLabelElement).htmlFor === field.id), `${lang}: the label is bound to the field`).toBe(true);
      expect(label.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING, `${lang}: the label comes first`).toBeTruthy();
      expect(field.getAttribute("placeholder"), `${lang}: no hint text inside`).toBeNull();
      expect(field.getAttribute("aria-label"), `${lang}: named by its visible label`).toBeNull();
      expect(field.value, lang).toBe("");
      cleanup();
    }
  });

  it("Enter in the field connects; an empty or blank field does nothing; Connect is greyed while the field is empty and while a read is busy", async () => {
    let answer: (v: typeof LINK_READ) => void = () => {};
    const checkLink = vi.fn(() => new Promise<typeof LINK_READ>((r) => { answer = r; }));
    render(<TeamSection t={t} team={team(NOT_CONNECTED, { checkLink })} />);
    const field = screen.getByRole("textbox", { name: FIELD }) as HTMLInputElement;
    const go = () => screen.getByRole("button", { name: "Connect" }) as HTMLButtonElement;
    const form = field.closest("form");
    expect(form, "the field and Connect sit in one form, so Enter connects").not.toBeNull();
    expect(form!.contains(go())).toBe(true);
    expect(go().type).toBe("submit");
    expect(go().disabled, "empty").toBe(true);
    fireEvent.submit(form!);
    fireEvent.change(field, { target: { value: "   " } });
    expect(go().disabled, "blank").toBe(true);
    fireEvent.submit(form!);
    expect(checkLink, "Enter on an empty or blank field reads nothing").not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: ` ${LINK} ` } });
    expect(go().disabled).toBe(false);
    await act(async () => { fireEvent.submit(form!); });
    expect(checkLink.mock.calls).toEqual([[LINK]]);
    expect(go().disabled, "busy").toBe(true);
    await act(async () => { fireEvent.submit(form!); });
    expect(checkLink, "Enter again while a read is busy reads nothing more").toHaveBeenCalledTimes(1);
    await act(async () => { answer(LINK_READ); });
    await screen.findByText(/Only continue if your IT person sent you this link\./);
  });

  it("has no file input and no Connect team storage… in any state", () => {
    const views: TeamView[] = [
      NOT_CONNECTED, { ...NOT_CONNECTED, problem: "team.json: no account", canDisconnect: true }, AFTER_CONTINUE,
      { ...AFTER_CONTINUE, action: "signingIn", canDisconnect: false }, CONNECTED, LOST, { ...LOST, action: "signIn", line: "signInAgain" },
    ];
    for (const view of views) {
      const { container } = render(<TeamSection t={t} team={team(view)} />);
      const what = `${view.state} ${view.action}`;
      expect(container.textContent, `${what}: the part is drawn`).not.toBe("");
      expect(container.querySelector('input[type="file"]'), what).toBeNull();
      expect(screen.queryByRole("button", { name: /Connect team storage/ }), what).toBeNull();
      expect(container.textContent, what).not.toMatch(/team file/);
      cleanup();
    }
  });

  it("opens the confirm screen for a link that arrived where the field is not drawn, and saves only on Continue", async () => {
    for (const view of [AFTER_CONTINUE, CONNECTED, LOST]) {
      const save = vi.fn(async () => {});
      const checkLink = vi.fn(async () => LINK_READ);
      render(<TeamSection t={t} team={team(view, { arrived: LINK, checkLink, save })} />);
      expect(screen.queryByRole("textbox"), `${view.state}: no field here`).toBeNull();
      await screen.findByText(/Only continue if your IT person sent you this link\./);
      expect(checkLink).toHaveBeenCalledWith(LINK);
      expect(save).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      });
      expect(save, view.state).toHaveBeenCalledWith(TEAM_JSON);
      cleanup();
    }
  });

  it("offers Sign in to team storage after Continue with Disconnect… as the way back, and only Cancel while the browser is open", () => {
    const tm = team(AFTER_CONTINUE);
    render(<TeamSection t={t} team={tm} />);
    expect(buttons()).toEqual(["Sign in to team storage", "Disconnect…"]);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to team storage" }));
    expect(tm.signIn).toHaveBeenCalledTimes(1);
    cleanup();
    const waiting = team({ ...AFTER_CONTINUE, action: "signingIn", canDisconnect: false });
    render(<TeamSection t={t} team={waiting} />);
    expect(screen.getByText("Waiting for the browser…")).toBeTruthy();
    expect(buttons()).toEqual(["Cancel"]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(waiting.cancel).toHaveBeenCalledTimes(1);
  });

  it("shows that another sign-in is open in the browser when Sign in is refused for it", async () => {
    const tm = team(AFTER_CONTINUE, { signIn: vi.fn(async () => Promise.reject("Finish the other sign-in in your browser first")) });
    render(<TeamSection t={t} team={tm} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in to team storage" }));
    });
    await screen.findByText("Finish the other sign-in in your browser first");
    expect(buttons()).toEqual(["Sign in to team storage", "Disconnect…"]);
  });

  it("shows that the meeting must stop first when Sign in is refused while it runs", async () => {
    const lost: TeamView = { ...LOST, action: "signIn", line: "signInAgain" };
    const tm = team(lost, { signIn: vi.fn(async () => Promise.reject("Stop the meeting first, then sign in to team storage")) });
    render(<TeamSection t={t} team={tm} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in to team storage" }));
    });
    await screen.findByText("Stop the meeting first, then sign in to team storage");
    expect(screen.getByText("Sign in again to keep team meetings up to date")).toBeTruthy();
  });

  it("shows why a sign-in with another company's account did not connect, wherever Sign in is offered", () => {
    const why = "This account does not belong to your company's storage";
    const views: TeamView[] = [
      { ...AFTER_CONTINUE, problem: why },
      { ...LOST, action: "signIn", line: "signInAgain", problem: why },
    ];
    for (const view of views) {
      render(<TeamSection t={t} team={team(view)} />);
      expect(screen.getByText(why)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Sign in to team storage" })).toBeTruthy();
      cleanup();
    }
  });

  it("shows who is connected to which storage, with Disconnect… as the one way out", () => {
    render(<TeamSection t={t} team={team(CONNECTED)} />);
    expect(screen.getByText("Connected as kari@example.com to acmearvidmeetings")).toBeTruthy();
    expect(buttons()).toEqual(["Copy link for a colleague", "Disconnect…"]);
  });

  it("shows the quiet line of a lost connection, with Sign in only where signing in helps and always Disconnect…", () => {
    const cases: [TeamView, string, string[]][] = [
      [{ ...LOST, action: "signIn", line: "signInAgain" }, "Sign in again to keep team meetings up to date", ["Sign in to team storage", "Disconnect…"]],
      [{ ...LOST, line: "notLetIn" }, "Your IT person has not given this account access yet", ["Disconnect…"]],
      [{ ...LOST, line: "cannotReach" }, "Arvid cannot reach your company's storage right now", ["Disconnect…"]],
      [{ ...LOST, line: "accessEnded" }, "Your company's storage no longer lets this account in", ["Disconnect…"]],
    ];
    for (const [view, line, want] of cases) {
      render(<TeamSection t={t} team={team(view)} />);
      expect(screen.getByText(line)).toBeTruthy();
      expect(buttons()).toEqual(want);
      cleanup();
    }
  });

  it("asks before Disconnect while take backs wait, and always says shared meetings stay", async () => {
    const disconnect = vi.fn(async (anyway: boolean) => (anyway ? { waiting: null, done: true } : { waiting: 2, done: false }));
    render(<TeamSection t={t} team={team(CONNECTED, { disconnect })} />);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect…" }));
    expect(screen.getByText("Meetings you shared stay in your company's storage.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    });
    expect(disconnect).toHaveBeenLastCalledWith(false);
    await screen.findByText("2 meetings you made private can still be seen by your colleagues. Disconnect anyway?");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Disconnect anyway" }));
    });
    expect(disconnect).toHaveBeenLastCalledWith(true);
  });

  it("says one meeting, not one meetings, when one take back waits", async () => {
    const disconnect = vi.fn(async () => ({ waiting: 1, done: false }));
    render(<TeamSection t={t} team={team(CONNECTED, { disconnect })} />);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect…" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    });
    await screen.findByText("1 meeting you made private can still be seen by your colleagues. Disconnect anyway?");
    expect(screen.queryByText(/1 meetings/)).toBeNull();
  });

  it("shows Rust's fixed refusals in the person's language and any other refusal as Rust gave it", async () => {
    const nbT = makeT("nb");
    const lost: TeamView = { ...LOST, action: "signIn", line: "signInAgain" };
    const tm = team(lost, { signIn: vi.fn(async () => Promise.reject("Stop the meeting first, then sign in to team storage")) });
    render(<TeamSection t={nbT} team={tm} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Logg inn på teamlagringen" }));
    });
    await screen.findByText("Stopp møtet først, og logg deretter inn på teamlagringen");
    expect(screen.queryByText("Stop the meeting first, then sign in to team storage")).toBeNull();
    cleanup();
    render(<TeamSection t={nbT} team={team({ ...AFTER_CONTINUE, problem: "This account does not belong to your company's storage" })} />);
    expect(screen.getByText("Denne kontoen hører ikke til bedriftens lagring")).toBeTruthy();
    cleanup();
    render(<TeamSection t={nbT} team={team({ ...NOT_CONNECTED, problem: "team.json: no account", canDisconnect: true })} />);
    expect(screen.getByText("team.json: no account")).toBeTruthy();
  });

  it("reads in Norwegian", () => {
    render(<TeamSection t={makeT("nb")} team={team(CONNECTED)} />);
    expect(screen.queryByText("Teammøter")).toBeNull();
    expect(screen.getByText("Koblet til acmearvidmeetings som kari@example.com")).toBeTruthy();
  });

  it("draws the field and Connect only where connecting is offered", () => {
    render(<TeamSection t={t} team={team(NOT_CONNECTED)} />);
    expect(screen.getByRole("textbox", { name: FIELD })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Connect" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: FIELD }), { target: { value: "   " } });
    expect((screen.getByRole("button", { name: "Connect" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const views: TeamView[] = [AFTER_CONTINUE, { ...AFTER_CONTINUE, action: "signingIn", canDisconnect: false }, CONNECTED, LOST, { ...LOST, action: "signIn", line: "signInAgain" }];
    for (const view of views) {
      const { container } = render(<TeamSection t={t} team={team(view)} />);
      const what = `${view.state} ${view.action}`;
      expect(container.textContent, `${what}: the part is drawn`).not.toBe("");
      expect(screen.queryByRole("textbox"), what).toBeNull();
      expect(screen.queryByRole("button", { name: "Connect" }), what).toBeNull();
      cleanup();
    }
    const { container } = render(<TeamSection t={t} team={team(OFF)} />);
    expect(container.textContent).toBe("");
  });

  it("reads a pasted link through Rust and shows the confirm screen for a link, saving only on Continue", async () => {
    const tm = team(NOT_CONNECTED);
    render(<TeamSection t={t} team={tm} />);
    await pasteLink(`  ${LINK}\n`);
    expect(tm.checkLink).toHaveBeenCalledWith(LINK);
    await screen.findByText("Team meetings will be copied to your company's storage acmearvidmeetings. New meetings will start as Team. Only continue if your IT person sent you this link.");
    expect(document.body.textContent).not.toContain(ZERO);
    expect(screen.queryByRole("textbox", { name: FIELD })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(tm.save).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: FIELD }) as HTMLInputElement).value).toBe("");
    await pasteLink(LINK);
    await screen.findByRole("button", { name: "Continue" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    });
    expect(tm.save).toHaveBeenCalledWith(TEAM_JSON);
  });

  it("says when a link's new meetings start as Private and when the account is another company account", async () => {
    const checkLink = vi.fn(async () => ({ text: TEAM_JSON, preview: { storage: "acmearvidmeetings", newMeetings: "private" as const, otherDirectory: true } }));
    render(<TeamSection t={t} team={team(NOT_CONNECTED, { checkLink })} />);
    await pasteLink(LINK);
    await screen.findByText("Team meetings will be copied to your company's storage acmearvidmeetings. New meetings will start as Private. Only continue if your IT person sent you this link.");
    expect(screen.getByText("This is a different company account from the one you use for AI.")).toBeTruthy();
  });

  it("shows a refused link as one line in the person's language, keeps what was pasted and saves nothing", async () => {
    const tm = team(NOT_CONNECTED, { checkLink: vi.fn(async () => Promise.reject("This link cannot connect team storage. Ask your IT person for the link again.")) });
    render(<TeamSection t={makeT("nb")} team={tm} />);
    await pasteLink("arvid://x", "Lim inn lenken fra IT-ansvarlig", "Koble til");
    await screen.findByText("Denne lenken kan ikke koble til teamlagring. Be IT-ansvarlig om å sende lenken på nytt.");
    expect(screen.queryByText("This link cannot connect team storage. Ask your IT person for the link again.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Fortsett" })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Lim inn lenken fra IT-ansvarlig" }) as HTMLInputElement).value).toBe("arvid://x");
    expect(tm.save).not.toHaveBeenCalled();
  });

  it("offers Copy link for a colleague only while connected, and says when the link is copied", async () => {
    const tm = team(CONNECTED);
    render(<TeamSection t={t} team={tm} />);
    expect(screen.queryByText("Link copied")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy link for a colleague" }));
    });
    expect(tm.copyLink).toHaveBeenCalledTimes(1);
    await screen.findByText("Link copied");
    cleanup();
    const views: TeamView[] = [NOT_CONNECTED, AFTER_CONTINUE, { ...AFTER_CONTINUE, action: "signingIn", canDisconnect: false }, LOST, { ...LOST, action: "signIn", line: "signInAgain" }];
    for (const view of views) {
      render(<TeamSection t={t} team={team(view)} />);
      expect(screen.queryByRole("button", { name: "Copy link for a colleague" }), `${view.state} ${view.action}`).toBeNull();
      cleanup();
    }
  });

  it("says nothing more when the clipboard did not take the link, and shows a refusal as one line", async () => {
    render(<TeamSection t={t} team={team(CONNECTED, { copyLink: vi.fn(async () => false) })} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy link for a colleague" }));
    });
    expect(screen.queryByText("Link copied")).toBeNull();
    cleanup();
    render(<TeamSection t={makeT("nb")} team={team(CONNECTED, { copyLink: vi.fn(async () => Promise.reject("Connect team storage first")) })} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Kopier lenke til en kollega" }));
    });
    await screen.findByText("Koble til teamlagring først");
    expect(screen.queryByText("Lenken er kopiert")).toBeNull();
  });

  it("takes Link copied away at the next action", async () => {
    render(<TeamSection t={t} team={team(CONNECTED)} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy link for a colleague" }));
    });
    await screen.findByText("Link copied");
    fireEvent.click(screen.getByRole("button", { name: "Disconnect…" }));
    expect(screen.queryByText("Link copied")).toBeNull();
  });

  it("opens the confirm screen for a link that arrived, and leaves an open confirm screen as it is when another arrives", async () => {
    const checkLink = vi.fn(async () => LINK_READ);
    const save = vi.fn(async () => {});
    const clearArrived = vi.fn();
    const { rerender } = render(<TeamSection t={t} team={team(NOT_CONNECTED, { arrived: LINK, checkLink, save, clearArrived })} />);
    await screen.findByText(/Only continue if your IT person sent you this link\./);
    expect(checkLink).toHaveBeenCalledWith(LINK);
    expect(clearArrived).toHaveBeenCalledTimes(1);
    rerender(<TeamSection t={t} team={team(NOT_CONNECTED, { arrived: OTHER, checkLink, save, clearArrived })} />);
    await act(async () => {});
    expect(clearArrived).toHaveBeenCalledTimes(2);
    expect(checkLink).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Only continue if your IT person sent you this link\./)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    });
    expect(save).toHaveBeenCalledWith(TEAM_JSON);
  });

  it("shows why a link that arrived cannot be used now, as the file import would, and saves nothing", async () => {
    const cases: [TeamView, string][] = [
      [NOT_CONNECTED, "Stop the meeting first, then connect team storage"],
      [CONNECTED, "Disconnect team storage first"],
      [CONNECTED, "You are already connected to this team storage."],
    ];
    for (const [view, why] of cases) {
      const tm = team(view, { arrived: LINK, checkLink: vi.fn(async () => Promise.reject(why)) });
      render(<TeamSection t={t} team={tm} />);
      await screen.findByText(why);
      expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
      expect(tm.save).not.toHaveBeenCalled();
      expect(tm.clearArrived).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it("shows the line for a link that arrived and cannot be read, and never puts the link in the field", async () => {
    const DAMAGED = LINK.slice(0, -40);
    const cases: ["en" | "nb", string, string, string][] = [
      ["en", "This link cannot connect team storage. Ask your IT person for the link again.", "This link cannot connect team storage. Ask your IT person for the link again.", FIELD],
      ["nb", "This version of Arvid cannot use this kind of storage yet.", "Denne versjonen av Arvid kan ikke bruke denne typen lagring ennå.", "Lim inn lenken fra IT-ansvarlig"],
    ];
    for (const [lang, why, line, box] of cases) {
      const tm = team(NOT_CONNECTED, { arrived: DAMAGED, checkLink: vi.fn(async () => Promise.reject(why)) });
      render(<TeamSection t={makeT(lang)} team={tm} />);
      await screen.findByText(line);
      expect(tm.checkLink).toHaveBeenCalledWith(DAMAGED);
      expect((screen.getByRole("textbox", { name: box }) as HTMLInputElement).value).toBe("");
      expect(document.body.textContent).not.toContain("connect-team");
      expect(tm.save).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("never puts the focus on Continue when a link that arrived opens the confirm screen, so Enter saves nothing", async () => {
    const tm = team(NOT_CONNECTED, { arrived: LINK });
    render(<TeamSection t={t} team={tm} />);
    const go = await screen.findByRole("button", { name: "Continue" });
    expect(document.activeElement).not.toBe(go);
    expect(go.closest("form")).toBeNull();
    const target = document.activeElement ?? document.body;
    fireEvent.keyDown(target, { key: "Enter" });
    fireEvent.keyUp(target, { key: "Enter" });
    await act(async () => {});
    expect(tm.save).not.toHaveBeenCalled();
  });

  it("opens Settings when a link arrives, and no window listens for the plugin's own link event", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const shell = readFileSync(resolve(here, "../../../src/shell/Shell.tsx"), "utf8");
    expect(shell).toMatch(/useEffect\(\(\) => \{ if \(team\.arrived !== null\) openSettings\("team"\); \}, \[team\.arrived, openSettings\]\);/);
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(resolve(dir, e.name)) : [resolve(dir, e.name)]));
    const files = walk(resolve(here, "../../../src"));
    expect(files.length).toBeGreaterThan(100);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/deep-link:\/\/|plugin-deep-link/);
  });

  it("no file of the team part reads a file or asks for team_check", () => {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/shell/team");
    const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
    expect(files).toEqual(expect.arrayContaining(["TeamSection.tsx", "TeamLinkBox.tsx", "useTeam.ts"]));
    for (const f of files) {
      expect(readFileSync(resolve(dir, f), "utf8"), f).not.toMatch(/type="file"|\.text\(\)|FileReader|"team_check"/);
    }
  });
});

describe("useTeam and Settings", () => {
  it("asks Rust when Settings opens and sends each action to its command; there is no team file command", async () => {
    fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_status_get" ? CONNECTED : cmd === "team_disconnect" ? { waiting: null, done: true } : undefined));
    const { result, rerender } = renderHook(({ open }) => useTeam(open), { initialProps: { open: false } });
    expect(fakes.invoke).not.toHaveBeenCalledWith("team_status_get");
    rerender({ open: true });
    await waitFor(() => expect(result.current.view).toEqual(CONNECTED));
    expect(fakes.listen).toHaveBeenCalledWith("team:status", expect.any(Function));
    expect("check" in result.current, "the part reads no team file").toBe(false);
    await act(async () => {
      await result.current.save(TEAM_JSON);
      await result.current.signIn();
      result.current.cancel();
      await result.current.disconnect(true);
    });
    const called = fakes.invoke.mock.calls.map((c) => c[0]);
    for (const cmd of ["team_save", "team_sign_in", "team_cancel", "team_disconnect"]) {
      expect(called).toContain(cmd);
    }
    expect(called).not.toContain("team_check");
    expect(called).not.toContain("storage_sync_retry");
    expect(fakes.invoke).toHaveBeenCalledWith("team_disconnect", { anyway: true });
  });

  it("asks the storage again once when Settings opens on a storage refusal, and not otherwise", async () => {
    const retries = () => fakes.invoke.mock.calls.filter((c) => c[0] === "storage_sync_retry").length;
    for (const line of ["notLetIn", "cannotReach", "accessEnded"] as const) {
      const lost: TeamView = { ...LOST, line };
      fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_status_get" ? lost : undefined));
      const { result, rerender, unmount } = renderHook(({ open }) => useTeam(open), { initialProps: { open: true } });
      await waitFor(() => expect(result.current.view).toEqual(lost));
      await waitFor(() => expect(retries()).toBe(1));
      expect(fakes.invoke).toHaveBeenCalledWith("storage_sync_retry");
      rerender({ open: true });
      await act(async () => {});
      expect(retries()).toBe(1);
      rerender({ open: false });
      rerender({ open: true });
      await waitFor(() => expect(retries()).toBe(2));
      unmount();
      fakes.invoke.mockClear();
    }
    for (const view of [CONNECTED, NOT_CONNECTED, AFTER_CONTINUE, { ...LOST, action: "signIn", line: "signInAgain" } as TeamView]) {
      fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_status_get" ? view : undefined));
      const { result, unmount } = renderHook(() => useTeam(true));
      await waitFor(() => expect(result.current.view).toEqual(view));
      await act(async () => {});
      expect(retries()).toBe(0);
      unmount();
      fakes.invoke.mockClear();
    }
  });

  const AREA: TeamArea = { fetchedAt: new Date(2026, 10, 20, 10, 36).getTime(), full: false, indexOff: false };

  it("says when the team's meetings on this computer were last updated, and when not all of them fit", () => {
    render(<TeamSection t={t} team={team(CONNECTED, { area: AREA })} />);
    expect(screen.getByText("Team meetings on this computer were last updated 2026-11-20 10:36")).toBeTruthy();
    expect(screen.queryByText("Not all of the team's meetings fit on this computer.")).toBeNull();
    cleanup();
    render(<TeamSection t={t} team={team(CONNECTED, { area: { ...AREA, full: true } })} />);
    expect(screen.getByText("Not all of the team's meetings fit on this computer.")).toBeTruthy();
  });

  it("says team meetings are searched through Index my meetings while that is off, in place of the time", () => {
    render(<TeamSection t={t} team={team(CONNECTED, { area: { fetchedAt: null, full: false, indexOff: true } })} />);
    expect(screen.getByText("Team meetings are searched through “Index my meetings”, which is off")).toBeTruthy();
    expect(screen.queryByText(/last updated/)).toBeNull();
  });

  it("keeps the last update while the team's meetings are kept, and says they are gone when access has ended", () => {
    render(<TeamSection t={t} team={team({ ...LOST, line: "cannotReach" }, { area: AREA })} />);
    expect(screen.getByText("Team meetings on this computer were last updated 2026-11-20 10:36")).toBeTruthy();
    cleanup();
    render(<TeamSection t={t} team={team({ ...LOST, line: "accessEnded" }, { area: AREA })} />);
    expect(screen.getByText("Your company's storage no longer lets this account in")).toBeTruthy();
    expect(screen.getByText("Team meetings are no longer on this computer.")).toBeTruthy();
    expect(screen.queryByText(/last updated/)).toBeNull();
  });

  it("shows none of the new lines when off, not connected, or before Rust has answered about the team's meetings", () => {
    const all: TeamArea = { fetchedAt: AREA.fetchedAt, full: true, indexOff: true };
    for (const view of [OFF, NOT_CONNECTED, AFTER_CONTINUE]) {
      const { container } = render(<TeamSection t={t} team={team(view, { area: all })} />);
      for (const text of ["last updated", "fit on this computer", "Index my meetings", "no longer on this computer"]) {
        expect(container.textContent, `${view.state}: ${text}`).not.toContain(text);
      }
      cleanup();
    }
    const { container } = render(<TeamSection t={t} team={team(CONNECTED, { area: null })} />);
    expect(container.textContent).not.toContain("last updated");
  });

  it("reads the team's meetings' state when Settings opens, and follows team:area", async () => {
    const area = { fetchedAt: 1, full: true, indexOff: false };
    fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_status_get" ? CONNECTED : cmd === "team_area_get" ? area : undefined));
    const handlers: Record<string, (e: { payload: unknown }) => void> = {};
    fakes.listen.mockImplementation((async (name: string, handler: (e: { payload: unknown }) => void) => {
      handlers[name] = handler;
      return () => {};
    }) as never);
    const { result } = renderHook(() => useTeam(true));
    await waitFor(() => expect(result.current.area).toEqual(area));
    expect(fakes.invoke).toHaveBeenCalledWith("team_area_get");
    await waitFor(() => expect(handlers["team:area"]).toBeTruthy());
    act(() => handlers["team:area"]({ payload: { fetchedAt: 2, full: false, indexOff: false } }));
    expect(result.current.area).toEqual({ fetchedAt: 2, full: false, indexOff: false });
    act(() => handlers["team:area"]({ payload: "not an area" }));
    expect(result.current.area, "an odd payload changes nothing").toEqual({ fetchedAt: 2, full: false, indexOff: false });
    fakes.listen.mockImplementation(async () => () => {});
  });

  it("sends a pasted link to Rust's link check and saves nothing", async () => {
    fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_link_check" ? LINK_READ : undefined));
    const { result } = renderHook(() => useTeam(false));
    let answer: unknown;
    await act(async () => {
      answer = await result.current.checkLink(LINK);
    });
    expect(fakes.invoke).toHaveBeenCalledWith("team_link_check", { link: LINK });
    expect(answer).toEqual(LINK_READ);
    expect(fakes.invoke.mock.calls.map((c) => c[0])).not.toContain("team_save");
  });

  it("copies the link Rust builds from the saved team file to the clipboard", async () => {
    fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_link_get" ? LINK : undefined));
    const { result } = renderHook(() => useTeam(false));
    let copied: boolean | undefined;
    await act(async () => {
      copied = await result.current.copyLink();
    });
    expect(fakes.invoke).toHaveBeenCalledWith("team_link_get");
    expect(fakes.writeText).toHaveBeenCalledWith(LINK);
    expect(copied).toBe(true);
  });

  it("takes a link Rust holds once it listens, and again each time Rust says one arrived", async () => {
    let arrive: (() => void) | undefined;
    fakes.listen.mockImplementation(async (name: string, handler: () => void) => {
      if (name === "team:link") arrive = handler;
      return () => {};
    });
    const answers: (string | null)[] = [LINK, null, OTHER];
    fakes.invoke.mockImplementation(async (cmd: string) => (cmd === "team_link_take" ? answers.shift() ?? null : undefined));
    const { result } = renderHook(() => useTeam(false));
    await waitFor(() => expect(result.current.arrived).toBe(LINK));
    const listenAt = fakes.listen.mock.calls.findIndex((c) => c[0] === "team:link");
    const takeAt = fakes.invoke.mock.calls.findIndex((c) => c[0] === "team_link_take");
    expect(fakes.listen.mock.invocationCallOrder[listenAt]).toBeLessThan(fakes.invoke.mock.invocationCallOrder[takeAt]);
    act(() => result.current.clearArrived());
    expect(result.current.arrived).toBeNull();
    await act(async () => {
      arrive?.();
    });
    expect(result.current.arrived).toBeNull();
    await act(async () => {
      arrive?.();
    });
    await waitFor(() => expect(result.current.arrived).toBe(OTHER));
    expect(fakes.invoke.mock.calls.filter((c) => c[0] === "team_link_take")).toHaveLength(3);
    fakes.listen.mockImplementation(async () => () => {});
  });

});
