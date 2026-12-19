// The real sharing calls: the one file of them that reaches the commands through Tauri.
import { invoke } from "@tauri-apps/api/core";
import { createSharing, type Sharing } from "./sharing";
import type { AskShared } from "../hooks/useSharedIds";

export const sharingWith = (syncFolder: (id: string) => void, subscribePassEnded?: (handler: () => void) => () => void): Sharing =>
  createSharing({ invoke, syncFolder, subscribePassEnded });

/** Rust's one answer to which of the person's own meetings are shared (the rows' pill). */
export const askShared: AskShared = (ids) => invoke("team_meetings_shared_get", { ids });
