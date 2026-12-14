// The real renamer: the one file of the rename that reaches the two commands through Tauri.
import { invoke } from "@tauri-apps/api/core";
import { createRenamer, type Renamer } from "./rename";

export const renamer: Renamer = createRenamer({ invoke });
