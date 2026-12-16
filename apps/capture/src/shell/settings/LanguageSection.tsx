// Settings → Language: the computer's language, English or Norwegian. "auto" stores nothing, so the
// system language decides at each launch (`detectLocale`); a language stores `arvid.locale`. The panel and the
// card read the same key when they open.
import type { LocaleChoice, Translate } from "../i18n";

const CONTROL =
  "h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function LanguageSection({ choice, t, onChange }: { choice: LocaleChoice; t: Translate; onChange: (choice: LocaleChoice) => void }) {
  return (
    <div className="space-y-2 border-t border-border/70 pt-4">
      <label htmlFor="settings-language" className="block text-xs font-medium text-muted-foreground">
        {t("shell.settings.languageTitle")}
      </label>
      <select id="settings-language" className={CONTROL} value={choice} onChange={(e) => onChange(e.target.value as LocaleChoice)}>
        <option value="auto">{t("shell.settings.languageAuto")}</option>
        <option value="en">English</option>
        <option value="nb">Norsk</option>
      </select>
    </div>
  );
}
