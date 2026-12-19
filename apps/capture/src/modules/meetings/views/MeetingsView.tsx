// The Meetings page, Home's Meetings card and the Meetings part of Settings: all over the one index client, so a switch
// changed in Settings reaches a Meetings screen shown under the dialog, and the card on Home.
import { useMemo } from "react";
import type { ViewProps } from "@/shell/contract";
import { useShell } from "@/shell/services";
import { openInCommands } from "@/lib/openInCommands";
import { indexClient } from "../lib/tauriIndex";
import { renamer } from "../lib/tauriName";
import { useTeamFetchedAt, useTeamResults } from "@/lib/teamView";
import { askShared, sharingWith } from "../lib/tauriSharing";
import { fetchForMeetings } from "../lib/tauriTeam";
import { WHOSE, type Whose } from "../lib/whose";
import { openMeetingFolder, openMeetingsFolder, openPluginPage } from "../lib/folder";
import { observeNear } from "../lib/near";
import { readPicture, readPicturePreview } from "../lib/pictures";
import { makeShrinkQueue } from "../lib/shrink";
import { readTeamPicture } from "../lib/teamPictures";
import type { PictureDeps } from "./ImageBlocks";
import { HomeCard } from "./HomeCard";
import { MeetingsScreen } from "./MeetingsScreen";
import { SettingsSection } from "./SettingsSection";
import { TeamHomeCard } from "./TeamHomeCard";

const pictures = { read: readPicture, readPreview: readPicturePreview, watch: observeNear(), shrink: makeShrinkQueue() };
const teamPictures: PictureDeps = { read: readTeamPicture, readPreview: readTeamPicture, watch: pictures.watch, shrink: pictures.shrink, missingKey: "meetings.teamPictures.unavailable" };

export function MeetingsView({ params }: ViewProps) {
  // Pressing a way to a meeting (`navigate({ module: "meetings", params: { id } })`) brings new params, so a new request.
  const request = useMemo(() => (params?.id ? { id: params.id } : null), [params]);
  // Words searched for on Home (`params.q`) go into the box; new params are a new ask, the same words too.
  const search = useMemo(() => (params?.q ? { q: params.q } : null), [params]);
  // Home's link to the team's meetings (`params.whose`) opens the list on that choice; new params are a new ask.
  const show = useMemo(() => (WHOSE.includes(params?.whose as Whose) ? { whose: params?.whose as Whose } : null), [params]);
  const teamRows = useTeamResults();
  // Sharing a meeting sends its folder through the meeting bus, and an open page asks again when a pass ends.
  const { meeting } = useShell();
  const team = useMemo(() => sharingWith((id) => meeting.syncFolder(id), (handler) => meeting.subscribePassEnded(handler)), [meeting]);
  return (
    <MeetingsScreen
      client={indexClient}
      openFolder={(id) => void openMeetingFolder(id)}
      openMeetingsFolder={() => void openMeetingsFolder()}
      openPluginPage={() => void openPluginPage()}
      pictures={pictures}
      teamPictures={teamPictures}
      rename={renamer}
      team={team}
      request={request}
      search={search}
      teamRows={teamRows}
      show={show}
      fetchTeam={fetchForMeetings}
      askShared={askShared}
      openIn={openInCommands}
    />
  );
}

export function MeetingsHomeCard() {
  // The team connection's change is only a new ask to Rust; the card decides nothing from it.
  return <HomeCard client={indexClient} askShared={askShared} again={useTeamResults()} />;
}

export function MeetingsTeamHomeCard() {
  return <TeamHomeCard client={indexClient} shows={useTeamResults()} fetchedAt={useTeamFetchedAt()} />;
}

export function MeetingsSettingsView() {
  return <SettingsSection client={indexClient} />;
}
