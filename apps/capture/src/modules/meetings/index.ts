// The Meetings module: a View, a card on Home (a search box and the latest meetings) and a Settings section. It has no
// Activity, so nothing of it runs while none of the three is shown.
import { FolderSearchIcon } from "lucide-react";
import type { ModuleDefinition } from "@/shell/contract";
import { MeetingsHomeCard, MeetingsSettingsView, MeetingsView } from "./views/MeetingsView";

export const meetings: ModuleDefinition = {
  id: "meetings",
  title: "meetings.title",
  icon: FolderSearchIcon,
  View: MeetingsView,
  home: { cards: [{ id: "recent", Component: MeetingsHomeCard }] },
  settings: { Section: MeetingsSettingsView },
};
