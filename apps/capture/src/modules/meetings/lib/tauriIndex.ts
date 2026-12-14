// The real client: the one file of the module that reaches the index commands and their event through Tauri.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createIndexClient, type IndexClient } from "./client";

export const indexClient: IndexClient = createIndexClient({ invoke, listen });
