// Every word of the page for adding a sound file, in English and Norwegian, as the approved flow has them. Prices and
// lengths are numbers from the platform, so they are never in the words.
import { describe, expect, it } from "vitest";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const WORDS: Record<string, [string, string]> = {
  "capture.add.title": ["Add a recording", "Legg til et opptak"],
  "capture.add.notAdded": ["Not added yet", "Ikke lagt til ennå"],
  "capture.add.back": ["Back to Capture", "Tilbake til Capture"],
  "capture.add.dropTitle": ["Drop a recording of a meeting here", "Slipp et opptak av et møte her"],
  "capture.add.dropText": ["For example from your phone. Arvid writes the transcript and the summary. You can add photos from the meeting too.", "For eksempel fra telefonen. Arvid skriver transkripsjonen og sammendraget. Du kan også legge til bilder fra møtet."],
  "capture.add.choose": ["Choose files", "Velg filer"],
  "capture.add.kinds": ["m4a, mp3, wav and other sound files", "m4a, mp3, wav og andre lydfiler"],
  "capture.add.stored": ["The sound is stored with Arvid only until the transcript is ready. Make sure the people in it know.", "Lyden lagres hos Arvid bare til transkripsjonen er klar. Sørg for at de som er med på den, vet om det."],
  "capture.add.sentAlong": ["Names and topic are sent along.", "Navn og tema sendes med."],
  "capture.add.namesWhy": ["So Arvid spells the names right", "Så Arvid skriver navnene riktig"],
  "capture.add.limit": ["Up to {max}", "Opptil {max}"],
  "capture.add.noSpeakers": ["The transcript does not show who is speaking.", "Transkripsjonen viser ikke hvem som snakker."],
  "capture.add.play": ["Play", "Spill av"],
  "capture.add.pause": ["Pause", "Pause"],
  "capture.add.place": ["Place in the recording", "Sted i opptaket"],
  "capture.add.language": ["Language in the recording", "Språk i opptaket"],
  "capture.add.replace": ["Replace", "Bytt fil"],
  "capture.add.noLength": ["length not known", "ukjent lengde"],
  "capture.add.name": ["Name", "Navn"],
  "capture.add.namePlaceholder": ["Untitled recording", "Opptak uten navn"],
  "capture.add.people": ["People", "Deltakere"],
  "capture.add.peoplePrompt": ["+ who was there?", "+ hvem var der?"],
  "capture.add.topic": ["Topic", "Tema"],
  "capture.add.topicPrompt": ["+ what about?", "+ hva handlet det om?"],
  "capture.add.date": ["Date and time", "Dato og klokkeslett"],
  "capture.add.day": ["Date", "Dato"],
  "capture.add.time": ["Time", "Klokkeslett"],
  "capture.add.dateSaved": ["This is when the file was saved. Change it if the meeting was at another time.", "Dette er da filen ble lagret. Endre det hvis møtet var på et annet tidspunkt."],
  "capture.add.dateNone": ["The file has no date, so today is filled in.", "Filen har ingen dato, så dagens dato er fylt inn."],
  "capture.add.notes": ["Notes", "Notater"],
  "capture.add.notesPlaceholder": ["Write notes here, also while you listen.", "Skriv notater her, gjerne mens du lytter."],
  "capture.add.about": ["About {n} credits", "Omtrent {n} kreditter"],
  "capture.add.perMinute": ["{m} min at {c} credits", "{m} min à {c} kreditter"],
  "capture.add.aMinute": ["{c} credits a minute", "{c} kreditter per minutt"],
  "capture.add.noLengthWhy": ["Arvid can't see how long this recording is.", "Arvid ser ikke hvor langt dette opptaket er."],
  "capture.add.after": ["Notes and photos can't be changed after you press Add.", "Notater og bilder kan ikke endres etter at du har lagt til."],
  "capture.add.discard": ["Discard", "Forkast"],
  "capture.add.discarded": ["“{name}” is discarded.", "«{name}» er forkastet."],
  "capture.add.undo": ["Undo", "Angre"],
  "capture.add.close": ["Close", "Lukk"],
  "capture.add.add": ["Add", "Legg til"],
  "capture.add.saving": ["Saving…", "Lagrer…"],
  "capture.add.notSaved": ["Arvid could not save this. Check that the disk has room and press Add again.", "Arvid kunne ikke lagre dette. Sjekk at det er plass på disken, og trykk Legg til igjen."],
  "capture.add.unreadable": ["“{name}” could not be read. Try m4a, mp3 or wav.", "«{name}» kunne ikke leses. Prøv m4a, mp3 eller wav."],
  "capture.add.video": ["“{name}” is a video. Save just the sound as m4a or mp3, and add that.", "«{name}» er en video. Lagre bare lyden som m4a eller mp3, og legg til den."],
  "capture.add.tooLong": ["“{name}” is {len} long. Arvid takes up to {max}. Split it and add each part.", "«{name}» varer i {len}. Arvid tar opptil {max}. Del den opp og legg til hver del."],
  "capture.add.tooLargeSplit": ["“{name}” is too large. Split it and add each part.", "«{name}» er for stor. Del den opp og legg til hver del."],
  "capture.add.tooLarge": ["“{name}” is too large. Save it as m4a or mp3, and add that.", "«{name}» er for stor. Lagre den som m4a eller mp3, og legg til den."],
  "capture.add.other": ["“{name}” is not a sound file or a photo.", "«{name}» er verken en lydfil eller et bilde."],
  "capture.add.two": ["One recording at a time. Add “{b}” afterwards.", "Ett opptak om gangen. Legg til «{b}» etterpå."],
  "capture.add.replaced": ["“{b}” took the place of “{a}”.", "«{b}» erstattet «{a}»."],
  "capture.add.sending": ["Sending the recording, {p} %", "Sender opptaket, {p} %"],
  "capture.add.writing": ["Writing the transcript", "Skriver transkripsjonen"],
  "capture.add.waiting": ["Waiting for the one before", "Venter på det forrige"],
  "capture.add.noYet": ["No transcript yet", "Ingen transkripsjon ennå"],
  "capture.add.none": ["No transcript", "Ingen transkripsjon"],
  "capture.add.quit": ["“{name}” is not added yet. If you quit now, what you wrote here is lost.", "«{name}» er ikke lagt til ennå. Avslutter du nå, mister du det du har skrevet her."],
  "capture.setup.pickYours": ["Pick what you speak", "Velg hva du snakker"],
  "shell.quit.quit": ["Quit", "Avslutt"],
  "shell.quit.keepOpen": ["Keep Arvid open", "La Arvid stå åpen"],
  "shell.update.unsaved": ["Add or discard the recording first.", "Legg til eller forkast opptaket først."],
};

describe("the words for adding a sound file", () => {
  it("are the approved ones in both languages", () => {
    for (const [key, [english, norwegian]] of Object.entries(WORDS)) {
      expect((en as Record<string, string>)[key], key).toBe(english);
      expect((nb as Record<string, string>)[key], key).toBe(norwegian);
    }
  });

  it("every word of the page has its Norwegian, with the same places to fill in", () => {
    const holes = (s: string | undefined) => [...(s ?? "").matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const keys = Object.keys(en).filter((k) => k.startsWith("capture.add."));
    expect(keys.length).toBeGreaterThan(60);
    for (const k of keys) {
      expect((nb as Record<string, string>)[k], k).toBeTruthy();
      expect(holes((nb as Record<string, string>)[k]), k).toEqual(holes((en as Record<string, string>)[k]));
    }
  });

  it("the thing is a recording everywhere; sound file is only said about the kind of file", () => {
    const kind = ["capture.add.kinds", "capture.add.other"];
    for (const table of [en, nb] as Array<Record<string, string>>)
      for (const [k, words] of Object.entries(table)) if (!kind.includes(k)) expect(words, k).not.toMatch(/sound file|lydfil/i);
  });

  it("none of them says upload, a service's name or a number of credits or hours", () => {
    for (const table of [en, nb] as Array<Record<string, string>>) {
      for (const [k, words] of Object.entries(table)) {
        if (k.startsWith("capture.add.")) expect(words, k).not.toMatch(/upload|last opp|soniox|google|server|\b\d+ (credits|kreditter|hours|timer)/i);
      }
    }
  });
});
