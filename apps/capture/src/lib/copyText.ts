// Puts a text on the clipboard through the clipboard plugin (the main window's capability allows writing, never
// reading). Resolves true once the clipboard took it and false when it did not, so a view can say "Copied" or nothing.
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

export async function copyText(text: string): Promise<boolean> {
  try {
    await writeText(text);
    return true;
  } catch {
    return false;
  }
}
