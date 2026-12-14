// The client over the ten index commands (the seven and the three of Settings' switch) and their progress event. It
// takes `invoke` and `listen` as arguments, so it knows nothing of Tauri; lib/tauriIndex.ts hands it the real ones.
// This is the only file that names a command.
import type {
  IndexError, IndexSettings, IndexStatus, Lines, LinesParams, ListParams, ListResult, MeetingPage, Progress, ScanResult,
  SearchParams, SearchResult,
} from "./types";

export const INDEX_COMMANDS = {
  status: "index_status",
  scan: "index_scan",
  rebuild: "index_rebuild",
  list: "index_list",
  search: "index_search",
  meeting: "index_meeting",
  lines: "index_lines",
} as const;

export const INDEX_SETTINGS_COMMANDS = {
  settings: "index_settings_get",
  setEnabled: "index_settings_set",
  openFolder: "index_open_folder",
} as const;

export const INDEX_PROGRESS_EVENT = "index:progress";

export interface IndexDeps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  listen: (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void>;
}

export interface IndexClient {
  status(): Promise<IndexStatus>;
  scan(): Promise<ScanResult>;
  rebuild(): Promise<{ started: true }>;
  list(params?: ListParams): Promise<ListResult>;
  search(params: SearchParams): Promise<SearchResult>;
  meeting(id: string): Promise<MeetingPage>;
  lines(params: LinesParams): Promise<Lines>;
  onProgress(handler: (p: Progress) => void): Promise<() => void>;
  settings(): Promise<IndexSettings>;
  setEnabled(enabled: boolean): Promise<IndexSettings>;
  openIndexFolder(): Promise<null>;
  /** Told after a change of the switch made through this client: the new value (false after a failed delete too). */
  onSwitch(handler: (on: boolean) => void): () => void;
}

const INTERNAL: IndexError = { code: -32603, message: "internal" };

/** A rejection as the screen may see it: the code, the message word and the helper's reason, nothing else. */
export function readIndexError(e: unknown): IndexError {
  if (typeof e !== "object" || e === null) return { ...INTERNAL };
  const o = e as { code?: unknown; message?: unknown; data?: unknown };
  if (typeof o.code !== "number" || typeof o.message !== "string" || o.message === "") return { ...INTERNAL };
  const out: IndexError = { code: o.code, message: o.message };
  const reason = typeof o.data === "object" && o.data !== null ? (o.data as { reason?: unknown }).reason : undefined;
  if (reason === "missing" || reason === "denied" || reason === "other") out.reason = reason;
  const file = typeof o.data === "object" && o.data !== null ? (o.data as { file?: unknown }).file : undefined;
  if (o.message === "delete_failed" && typeof file === "string" && file !== "" && !/[/\\]/.test(file)) out.file = file;
  return out;
}

function readProgress(payload: unknown): Progress | null {
  if (typeof payload !== "object" || payload === null) return null;
  const { done, total } = payload as { done?: unknown; total?: unknown };
  if (!Number.isInteger(done) || !Number.isInteger(total)) return null;
  const d = done as number;
  const t = total as number;
  return d >= 0 && d <= t ? { done: d, total: t } : null;
}

export function createIndexClient(deps: IndexDeps): IndexClient {
  const call = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    try {
      return (args === undefined ? await deps.invoke(cmd) : await deps.invoke(cmd, args)) as T;
    } catch (e) {
      throw readIndexError(e);
    }
  };
  const switches = new Set<(on: boolean) => void>();
  const tell = (on: boolean) => { for (const h of [...switches]) h(on); };
  return {
    status: () => call(INDEX_COMMANDS.status),
    scan: () => call(INDEX_COMMANDS.scan),
    rebuild: () => call(INDEX_COMMANDS.rebuild),
    list: (params) => call(INDEX_COMMANDS.list, { params: params ?? {} }),
    search: (params) => call(INDEX_COMMANDS.search, { params }),
    meeting: (id) => call(INDEX_COMMANDS.meeting, { params: { id } }),
    lines: (params) => call(INDEX_COMMANDS.lines, { params }),
    settings: () => call(INDEX_SETTINGS_COMMANDS.settings),
    setEnabled: async (enabled) => {
      try {
        const answer = await call<IndexSettings>(INDEX_SETTINGS_COMMANDS.setEnabled, { enabled });
        tell(answer.enabled);
        return answer;
      } catch (e) {
        if ((e as IndexError).message === "delete_failed") tell(false);
        throw e;
      }
    },
    openIndexFolder: () => call(INDEX_SETTINGS_COMMANDS.openFolder),
    onSwitch: (handler) => {
      switches.add(handler);
      return () => { switches.delete(handler); };
    },
    onProgress: (handler) =>
      deps.listen(INDEX_PROGRESS_EVENT, (e) => {
        const p = readProgress(e.payload);
        if (p) handler(p);
      }),
  };
}
