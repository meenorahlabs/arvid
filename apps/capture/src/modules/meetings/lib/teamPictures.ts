// The module's one reader of a colleague's photo: Rust fetches it and answers its bytes. Only an id of two non-empty
// parts around one `/` and a photo name reach Rust; a refusal or any other answer is null, and nothing is logged here.
import { invoke } from "@tauri-apps/api/core";
import { PICTURE_NAME } from "./pictures";

export async function readTeamPicture(id: string, name: string): Promise<Uint8Array | null> {
  const parts = id.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1] || !PICTURE_NAME.test(name)) return null;
  try {
    const got: unknown = await invoke("team_picture_get", { id, name });
    return got instanceof ArrayBuffer && got.byteLength > 0 ? new Uint8Array(got) : null;
  } catch {
    return null;
  }
}
