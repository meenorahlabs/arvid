// @vitest-environment jsdom
// The signed-out Account row in server mode (the closed build) names the sign-in the configuration chose, not
// always plain Google. Props only. Made-up domains.
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { makeT } from "@/shell/i18n";
import type { LoginView } from "@/shell/login/useLogin";
import { LoginSection } from "@/shell/login/LoginSection";

const t = makeT("en");
const out: LoginView = { supported: true, configured: true, status: "signedOut", name: null, email: null, reason: null, lastError: null, direct: false, provider: "google", setup: null };
const row = (v: LoginView) => render(<LoginSection view={v} t={t} onSignIn={vi.fn()} onCancel={vi.fn()} onSignOut={vi.fn()} />);

describe("the signed-out row in server mode", () => {
  it("no domain in the view: the plain Google label, a fallback no Google setup in server mode reaches", () => {
    row(out);
    expect(screen.getByText(t("shell.settings.loginProvider"))).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with Google" })).not.toBeNull();
  });
  it("a Microsoft choice names Microsoft and shows no Google label", () => {
    row({ ...out, provider: "microsoft" });
    expect(screen.getByText("Microsoft")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).not.toBeNull();
    expect(screen.queryByText(/Google/)).toBeNull();
  });
  it("a Google choice with its own domain names that domain, not the build's", () => {
    row({ ...out, signInDomain: "acme.example" });
    expect(screen.getByText("Google (acme.example)")).not.toBeNull();
    expect(screen.queryByText(t("shell.settings.loginProvider"))).toBeNull();
  });
});
