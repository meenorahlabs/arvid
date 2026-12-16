// The Meetings page, Home's Meetings card and the Meetings part of Settings: all over the one index client, so a switch
// changed in Settings reaches a Meetings screen shown under the dialog, and the card on Home.
import { useMemo } from "react";
import type { ViewProps } from "@/shell/contract";
import { indexClient } from "../lib/tauriIndex";
import { renamer } from "../lib/tauriName";
import { openMeetingFolder, openMeetingsFolder, openPluginPage } from "../lib/folder";
import { observeNear } from "../lib/near";
import { readPicture, readPicturePreview } from "../lib/pictures";
import { makeShrinkQueue } from "../lib/shrink";
import { HomeCard } from "./HomeCard";
import { MeetingsScreen } from "./MeetingsScreen";
import { SettingsSection } from "./SettingsSection";

const pictures = { read: readPicture, readPreview: readPicturePreview, watch: observeNear(), shrink: makeShrinkQueue() };

export function MeetingsView({ params }: ViewProps) {
  // Pressing a way to a meeting (`navigate({ module: "meetings", params: { id } })`) brings new params, so a new request.
  const request = useMemo(() => (params?.id ? { id: params.id } : null), [params]);
  // Words searched for on Home (`params.q`) go into the box; new params are a new ask, the same words too.
  const search = useMemo(() => (params?.q ? { q: params.q } : null), [params]);
  return (
    <MeetingsScreen
      client={indexClient}
      openFolder={(id) => void openMeetingFolder(id)}
      openMeetingsFolder={() => void openMeetingsFolder()}
      openPluginPage={() => void openPluginPage()}
      pictures={pictures}
      rename={renamer}
      request={request}
      search={search}
    />
  );
}

export function MeetingsHomeCard() {
  return <HomeCard client={indexClient} />;
}

export function MeetingsSettingsView() {
  return <SettingsSection client={indexClient} />;
}
