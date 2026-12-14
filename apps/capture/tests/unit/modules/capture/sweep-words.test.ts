// The meeting screen's, the panel's and the upload list's plain lines, en and
// nb, as en.ts and nb.ts hold them: no file, window or server name, no status
// code, no placeholder for an error or a size, no "src". (The keys are read by
// the views as literals; i18n.test.ts checks that both ways.)
import { describe, expect, it } from "vitest";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const WORDS: Array<[key: string, en: string, nb: string]> = [
  ["capture.captions.degraded", "Some of what is said is not being written down right now.", "Noe av det som blir sagt, blir ikke skrevet ned akkurat nå."],
  ["capture.captions.sourceTag", "original", "original"],
  ["capture.captions.interimTag", "original · not final yet", "original · ikke ferdig"],
  ["capture.panel.sourceTag", "original", "original"],
  ["capture.panel.interimTag", "original · not final yet", "original · ikke ferdig"],
  ["capture.footer.syncOffTitle", "Uploads to your company's storage stopped. Open Settings to check the sign-in.", "Opplastingen til bedriftens lagring stoppet. Åpne Innstillinger og sjekk innloggingen."],
  ["capture.setup.aiProjectInvalidTitle", "The AI setup file is not valid. Import the setup files again in Settings.", "Oppsettfilen for KI er ikke gyldig. Importer oppsettfilene på nytt under Innstillinger."],
  ["capture.upload.failed", "failed — try again", "mislyktes — prøv igjen"],
  ["capture.upload.reason.unauthorized", "the upload was refused — check the setup in Settings", "opplastingen ble avvist — sjekk oppsettet under Innstillinger"],
  ["capture.panel.imageEmitFailed", "not sent — add the image again", "ikke sendt — legg til bildet igjen"],
];
const TECHNICAL = /\{error\}|\{size\}|\bsrc\b|ai\.json|token|Capture|401|403|503|Transcription degraded|Sync is off/;

describe("the sweep's plain lines", () => {
  for (const [key, enWords, nbWords] of WORDS) {
    it(key, () => {
      expect(en[key as MessageKey]).toBe(enWords);
      expect(nb[key as MessageKey]).toBe(nbWords);
      expect(`${enWords} ${nbWords}`).not.toMatch(TECHNICAL);
    });
  }

  it("the upload reasons that were plain already are kept", () => {
    expect(en["capture.upload.reason.interrupted" as MessageKey]).toBe("Arvid closed before the upload finished — start it again");
    expect(en["capture.upload.reason.notStarted" as MessageKey]).toBe("the server never started this job — start it again");
    expect(en["capture.upload.reason.unknownJob" as MessageKey]).toBe("the server has no record of this job");
    expect(en["capture.upload.reason.resultMissing" as MessageKey]).toBe("the server no longer has the transcript");
  });
});
