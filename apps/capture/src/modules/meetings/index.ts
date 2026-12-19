// The Meetings module: a View, two cards on Home (a search box with the latest meetings, and the team's newest
// meetings) and a Settings section. It has no Activity, so nothing of it runs while none of them is shown.
import { FolderSearchIcon } from "lucide-react";
import type { ModuleDefinition } from "@/shell/contract";
import { MeetingsHomeCard, MeetingsSettingsView, MeetingsTeamHomeCard, MeetingsView } from "./views/MeetingsView";

export const meetings: ModuleDefinition = {
  id: "meetings",
  title: "meetings.title",
  icon: FolderSearchIcon,
  View: MeetingsView,
  home: { cards: [{ id: "recent", Component: MeetingsHomeCard }, { id: "team", Component: MeetingsTeamHomeCard }] },
  settings: { Section: MeetingsSettingsView, section: "meetings" },
};
