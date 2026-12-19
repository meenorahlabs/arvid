// Capture's ModuleDefinition (spec §2.1). `Activity` is the hoisted session —
// App.tsx:103-839, now activity/CaptureSession.tsx — mounted once by the shell
// above the router for the app's lifetime; `View` is the page it used to render
// (views/CaptureView.tsx), mounted while Capture is the current route. The panel
// is declared as the secondary window it already is, and `home` is what Capture
// contributes to Hjem (§7.2).
import { MicIcon } from "lucide-react";
import type { ModuleDefinition } from "@/shell/contract";
import { CaptureSession } from "./activity/CaptureSession";
import { CaptureView } from "./views/CaptureView";
import { CaptureStripPart } from "./views/strip-part";
import { CaptureSettingsSection } from "./views/settings-section";
import { AddFileAction } from "./views/add-button";
import { CurrentMeetingCard, LastMeetingCard, ProcessingCard } from "./views/home-cards";
import { cardIsOnlineCall } from "./hooks/useCardLine";
import { CAPTURE_ROOT, EVENTS_DIR } from "./storage";

export const capture: ModuleDefinition = {
  id: "capture",
  title: "capture.title",
  icon: MicIcon,
  View: CaptureView,
  Activity: CaptureSession,
  strip: { Component: CaptureStripPart },
  settings: { Section: CaptureSettingsSection, section: "meetings" },
  home: {
    // Opens the setup box on the live view; it does NOT start a meeting — the
    // box's "Start recording" does, after one look at where the meeting is and
    // its languages (§7.2, §13). `view` and `setup` are read by CaptureView (§3.4).
    primaryAction: {
      label: "capture.home.startMeeting",
      onInvoke: (nav, how) => nav({
        module: "capture",
        params: { view: "live", setup: how === "record" ? "record" : "open", ...(how === "record" && cardIsOnlineCall() ? { call: "online" } : {}) },
      }),
    },
    actions: [AddFileAction],
    cards: [
      { id: "current-meeting", Component: CurrentMeetingCard },
      { id: "last-meeting", Component: LastMeetingCard },
      { id: "processing", Component: ProcessingCard },
    ],
  },
  storage: { root: CAPTURE_ROOT, meetings: EVENTS_DIR },
  // The floating meeting panel: panel.html → this folder's panel/. `label` is
  // the Tauri window label and names src-tauri/capabilities/panel.json;
  // `sourceDir` is relative to src/ and is what the secondary-window import
  // guard (tests/unit/shell/panel-imports.test.ts) scans — rule 5.
  windows: [{ label: "panel", sourceDir: "modules/capture/panel" }],
};
