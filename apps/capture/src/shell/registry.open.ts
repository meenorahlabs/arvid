// The open build's twin of registry.ts: Capture and Meetings are its modules.
import type { ModuleDefinition } from "./contract";
import { capture } from "@/modules/capture";
import { meetings } from "@/modules/meetings";

export const MODULES: readonly ModuleDefinition[] = [capture, meetings];
