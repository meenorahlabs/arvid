// The Meetings page, and the Meetings part of Settings: both over the one index client, so a switch changed in Settings
// reaches a Meetings screen shown under the dialog.
import { useMemo } from "react";
import type { ViewProps } from "@/shell/contract";
import { indexClient } from "../lib/tauriIndex";
import { renamer } from "../lib/tauriName";
import { openMeetingFolder, openPluginPage } from "../lib/folder";
import { observeNear } from "../lib/near";
import { readPicture, readPicturePreview } from "../lib/pictures";
import { makeShrinkQueue } from "../lib/shrink";
import { MeetingsScreen } from "./MeetingsScreen";
import { SettingsSection } from "./SettingsSection";

const pictures = { read: readPicture, readPreview: readPicturePreview, watch: observeNear(), shrink: makeShrinkQueue() };

export function MeetingsView({ params }: ViewProps) {
  // Pressing a way to a meeting (`navigate({ module: "meetings", params: { id } })`) brings new params, so a new request.
  const request = useMemo(() => (params?.id ? { id: params.id } : null), [params]);
  return (
    <MeetingsScreen
      client={indexClient}
      openFolder={(id) => void openMeetingFolder(id)}
      openPluginPage={() => void openPluginPage()}
      pictures={pictures}
      rename={renamer}
      request={request}
    />
  );
}

export function MeetingsSettingsView() {
  return <SettingsSection client={indexClient} />;
}
