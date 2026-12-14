// The View's one door into the Activity (spec §2.5). Throws outside
// <CaptureSession>: a View rendered on its own is a wiring bug, never a stub.
import { useContext } from "react";
import { CaptureContext, type CaptureContextValue } from "./context";

export function useCaptureSession(): CaptureContextValue {
  const value = useContext(CaptureContext);
  if (value === null) {
    throw new Error(
      "useCaptureSession() called outside <CaptureSession>: the View is mounted by the shell inside Capture's Activity",
    );
  }
  return value;
}
