// The Meetings module: a View and a Settings section, nothing else, so nothing of it runs before its screen or Settings is opened.
import { FolderSearchIcon } from "lucide-react";
import type { ModuleDefinition } from "@/shell/contract";
import { MeetingsSettingsView, MeetingsView } from "./views/MeetingsView";

export const meetings: ModuleDefinition = {
  id: "meetings",
  title: "Meetings",
  icon: FolderSearchIcon,
  View: MeetingsView,
  settings: { Section: MeetingsSettingsView },
};
