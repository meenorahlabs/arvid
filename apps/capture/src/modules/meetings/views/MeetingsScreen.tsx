// The Meetings screen: the heading, the search box, the filters and sorts, and the content: the list, or the hits while
// the box holds words. The list and the search share one content slot: one request in flight at a time, the newest
// wanted one waiting for it, and the answer of an older one dropped. The screen also scans the index (hooks/useIndexScans),
// reads its status and progress, and says what state it is in: building, empty, refused or unavailable. While the
// index is switched off it shows only that, asks nothing, and goes on again when the switch is turned on.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { PluginHint } from "@/components/blocks/plugin-hint";
import { useShell } from "@/shell/services";
import type { IndexClient } from "../lib/client";
import type { IndexStatus, ListParams, ListResult, Progress, SearchParams, SearchResult } from "../lib/types";
import { formatDate } from "../lib/format";
import { useIndexScans, type ScanAnswer } from "../hooks/useIndexScans";
import {
  EMPTY_FILTERS, TYPING_WAIT_MS, listParams, searchParams, type FilterState, type ListSort, type Order, type SearchSort,
} from "../lib/params";
import { Filters } from "./Filters";
import { IndexLine } from "./IndexLine";
import { Hits } from "./Hits";
import { MeetingList } from "./MeetingList";
import type { PictureDeps } from "./ImageBlocks";
import type { Renamer } from "../lib/rename";
import { MeetingPage, type PageTarget } from "./MeetingPage";
import { PageScroll } from "./PageScroll";
import { useAddedRows, useAddedService } from "../hooks/useAdded";

type Request = { kind: "list"; params: ListParams } | { kind: "search"; params: SearchParams };

const wordOf = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { message?: unknown }).message : undefined);

export function MeetingsScreen({ client, openFolder, openMeetingsFolder, openPluginPage, pictures, rename, request, search }: {
  client: IndexClient; openFolder: (id: string) => void; openMeetingsFolder?: () => void; openPluginPage: () => void; pictures?: PictureDeps; rename?: Renamer;
  /** Words to search for, put in the box as if typed. A new object is a new ask. */
  search?: { q: string } | null;
  /** A meeting to open: the index is scanned first, since it learns of a new meeting there. A new object is a new request. */
  request?: { id: string } | null;
}) {
  const { t, locale, openSettings, meeting } = useShell();
  const added = useAddedService();
  // The meeting being recorded now: read first, then followed (the bus does not replay), so a screen opened mid-meeting says so at once.
  const current = useSyncExternalStore(meeting.subscribeCurrent, meeting.getCurrent);
  const liveId = current?.folderName ?? null;
  // Counts what the person does on the screen, so a late answer to a request never pulls them away from it.
  const moved = useRef(0);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [sort, setSort] = useState<ListSort>("date");
  const [order, setOrder] = useState<Order>("desc");
  const [searchSort, setSearchSort] = useState<SearchSort>("relevance");
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<ListResult | null>(null);
  const [found, setFound] = useState<SearchResult | null>(null);
  const [open, setOpen] = useState<{ id: string; target: PageTarget | null } | null>(null);
  // The page has its own scroll part, so the window is short while it is open: the list's place is kept here for Back.
  const place = useRef<number | null>(null);
  const openPage = (next: { id: string; target: PageTarget | null }) => {
    if (open === null) place.current = window.scrollY;
    setOpen(next);
  };
  useLayoutEffect(() => {
    if (open !== null || place.current === null) return;
    window.scrollTo(0, place.current);
    place.current = null;
  }, [open]);
  const [failure, setFailure] = useState<"unavailable" | "failed" | null>(null);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [refused, setRefused] = useState(false);
  const [indexDown, setIndexDown] = useState(false);
  const [paused, setPaused] = useState(false);
  // Unknown until the first status answer; "off" (the switch is off) shows only the off state.
  const [indexOn, setIndexOn] = useState<boolean | null>(null);

  // The search box is applied after the last key; every control at once.
  useEffect(() => {
    if (indexOn === false) return;
    if (text.trim() === "") { setQuery(""); return; }
    const id = setTimeout(() => setQuery(text.trim()), TYPING_WAIT_MS);
    return () => clearTimeout(id);
  }, [text, indexOn]);

  useEffect(() => {
    if (!search) return;
    moved.current += 1;
    setOpen(null);
    setText(search.q);
  }, [search]);

  const searching = text.trim() !== "";
  const onFilters = (next: FilterState) => {
    moved.current += 1;
    setQuery(text.trim());
    setFilters(next);
  };
  const onSearchSort = (s: SearchSort) => { setQuery(text.trim()); setSearchSort(s); };

  const wanted = useMemo(() => {
    const r: Request = query === "" ? { kind: "list", params: listParams(sort, order, filters) } : { kind: "search", params: searchParams(query, searchSort, filters) };
    return JSON.stringify(r);
  }, [filters, sort, order, searchSort, query]);

  const alive = useRef(true);
  const inFlight = useRef(false);
  const waiting = useRef<Request | null>(null);
  const lastRejected = useRef<"restarting" | "timeout" | null>(null);
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const searchingRef = useRef(searching);
  searchingRef.current = searching;
  const clientRef = useRef(client);
  clientRef.current = client;
  const offRef = useRef(false);

  // Any command answering `off` leads here: the page closes, what waits or shows of the old index goes.
  const goOff = () => {
    offRef.current = true;
    waiting.current = null;
    setIndexOn(false);
    setOpen(null);
    setProgress(null);
    setResult(null);
    setFound(null);
    setStatus(null);
    setFailure(null);
    setRefused(false);
    setIndexDown(false);
    setPaused(false);
  };
  const goOffRef = useRef(goOff);
  goOffRef.current = goOff;
  const pageClient = useMemo<IndexClient>(() => {
    const told = <T,>(p: Promise<T>) => p.catch((e) => { if (wordOf(e) === "off") goOffRef.current(); throw e; });
    return { ...client, meeting: (id) => told(client.meeting(id)), lines: (params) => told(client.lines(params)) };
  }, [client]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // The one content slot: a request waits while another is in flight, and the answer of an older one is dropped.
  const send = (r: Request) => {
    inFlight.current = true;
    const done = (apply: (() => void) | null) => {
      inFlight.current = false;
      const next = waiting.current;
      waiting.current = null;
      if (next) send(next);
      else if (apply && alive.current) apply();
    };
    const ok = (set: () => void) => () => { lastRejected.current = null; done(() => { setFailure(null); set(); }); };
    const fail = (e: unknown) => {
      const word = wordOf(e);
      if (word === "off") { goOffRef.current(); done(null); return; }
      lastRejected.current = word === "restarting" || word === "timeout" ? word : null;
      done(word === "restarting" ? null : () => setFailure(word === "unavailable" ? "unavailable" : "failed"));
    };
    if (r.kind === "list") {
      clientRef.current.list(r.params).then((a) => ok(() => setResult(a))(), fail);
    } else {
      clientRef.current.search(r.params).then((a) => ok(() => setFound(a))(), fail);
    }
  };
  const submit = (r: Request) => {
    if (offRef.current) return;
    if (inFlight.current) waiting.current = r;
    else send(r);
  };
  const reask = () => submit(JSON.parse(wantedRef.current) as Request);

  useEffect(() => {
    submit(JSON.parse(wanted) as Request);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  const readStatus = () => {
    clientRef.current.status().then(
      (s) => { if (alive.current && !offRef.current) { setStatus(s); setIndexOn((v) => v ?? true); } },
      (e) => {
        if (!alive.current) return;
        if (wordOf(e) === "off") goOffRef.current();
        else { setIndexOn((v) => v ?? true); if (wordOf(e) === "unavailable") setIndexDown(true); }
      },
    );
  };

  const onAnswer = (a: ScanAnswer) => {
    if (!a.ok && a.error.message === "off") { goOff(); return; }
    setProgress(null);
    readStatus();
    let fresh = false;
    if (a.ok) {
      setRefused(false);
      setIndexDown(false);
      fresh = a.result.added + a.result.changed + a.result.removed > 0;
    } else if (a.error.message === "events_unreadable") {
      setRefused(a.error.reason !== "missing");
    } else if (a.error.message === "unavailable") {
      setIndexDown(true);
    }
    if (fresh || (lastRejected.current && !inFlight.current && !waiting.current)) reask();
  };
  const { scanning, scanNow } = useIndexScans({ client, paused, enabled: indexOn === true, onAnswer });
  // After a rename the index is scanned again; the scan's own answer, or its progress notice, asks the list or the search again.
  const renamed = () => scanNow();

  // A request opens its meeting after a scan, once the index has answered with it. With the index off it waits for the
  // switch; an index that does not answer (or does not know the meeting) leaves the list as it is, and the request is
  // used up. A person who has gone elsewhere meanwhile (another meeting, a search, a filter) is not pulled away.
  const opened = useRef<object | null>(null);
  useEffect(() => {
    if (!request || indexOn !== true || opened.current === request) return;
    let live = true;
    const since = moved.current;
    void scanNow().then(() => {
      if (!live || offRef.current) return;
      pageClient.meeting(request.id).then(() => {
        if (!live || offRef.current || opened.current === request) return;
        opened.current = request;
        if (moved.current === since) openPage({ id: request.id, target: null });
      }, (e) => {
        if (live && wordOf(e) !== "off") opened.current = request;
      });
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, indexOn]);
  const rowState = useAddedRows(added, result?.meetings.filter((m) => m.kind === "upload").map((m) => m.id) ?? []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    clientRef.current.onProgress((p) => {
      if (!alive.current || offRef.current) return;
      if (p.done < p.total) {
        setProgress(p);
        if (!searchingRef.current && (JSON.parse(wantedRef.current) as Request).kind === "list") reask();
      } else {
        setProgress(null);
        setPaused(false);
        readStatus();
        reask();
      }
    }).then((un) => { if (alive.current) unlisten = un; else un(); }, () => {});
    readStatus();
    // "Index my meetings" turned off or on in Settings: off at once; on, the screen asks again and scans at once.
    const unswitch = clientRef.current.onSwitch((on) => {
      if (!alive.current) return;
      if (!on) goOffRef.current();
      else if (offRef.current) {
        offRef.current = false;
        setIndexOn(true);
        readStatus();
        reask();
      }
    });
    return () => { unlisten?.(); unswitch(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rebuild = () => {
    if (paused) return;
    setPaused(true);
    clientRef.current.rebuild().then(() => {}, (e) => { if (!alive.current) return; if (wordOf(e) === "off") goOffRef.current(); else setPaused(false); });
  };

  const down = failure === "unavailable" || indexDown || status?.state === "unavailable";
  const oldRows = refused && status !== null && status.meetings > 0;
  const showRows = !refused || oldRows;

  let content;
  if (down) {
    content = <p className="px-1 text-sm text-muted-foreground">{t("meetings.state.unavailable")}</p>;
  } else {
    let rows = null;
    if (!showRows) rows = null;
    else if (failure) rows = <p className="px-1 text-sm text-muted-foreground">{t("meetings.state.failed")}</p>;
    else if (searching && found) rows = <Hits result={found} t={t} locale={locale} onOpen={(id, target) => { moved.current += 1; openPage({ id, target }); }} />;
    else if (result && !searching && result.total === 0 && !scanning && !progress && !refused) {
      rows = <p className="px-1 text-sm text-muted-foreground">{t("meetings.state.empty")}</p>;
    } else if (result && !(result.total === 0 && !searching)) {
      rows = <MeetingList meetings={result.meetings} total={result.total} t={t} locale={locale} onOpen={(id) => { moved.current += 1; openPage({ id, target: null }); }} liveId={liveId} sounds={added !== null} stateOf={rowState} />;
    }
    content = (
      <>
        {refused && (
          <div className="rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-sm text-foreground">{t("meetings.state.refused")}</div>
        )}
        {oldRows && (
          <p className="px-1 text-xs text-muted-foreground">
            {status.last_read_at === null ? t("meetings.state.oldRowsNoTime") : t("meetings.state.oldRows", { time: formatDate(status.last_read_at, locale) })}
          </p>
        )}
        {rows}
      </>
    );
  }

  if (indexOn === false) {
    return (
      <div className="flex min-h-full flex-col gap-4 p-6">
        <h1 className="font-display text-2xl font-medium tracking-tight">{t("meetings.title")}</h1>
        <div className="flex flex-col items-start gap-1.5">
          <p className="text-sm font-medium text-foreground">{t("meetings.off.title")}</p>
          <p className="text-sm text-muted-foreground">{t("meetings.off.text")}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={openSettings}>{t("meetings.off.open")}</Button>
        </div>
        <PluginHint link={t("meetings.pluginHint")} onOpen={openPluginPage} />
      </div>
    );
  }

  // The page takes the place of the box, the filters and the content; the screen keeps their state for Back.
  if (open) {
    return (
      <PageScroll key={open.id}>
        <MeetingPage client={pageClient} id={open.id} target={open.target} onBack={() => { moved.current += 1; setOpen(null); }} openFolder={openFolder} pictures={pictures} rename={rename} onRenamed={renamed} />
      </PageScroll>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex flex-1 flex-col gap-4 p-6">
        <div className="flex items-center justify-between gap-3">
          <h1 className="font-display text-2xl font-medium tracking-tight">{t("meetings.title")}</h1>
          {openMeetingsFolder && <Button variant="outline" size="sm" onClick={openMeetingsFolder}>{t("meetings.openFolder")}</Button>}
        </div>
        <input
          type="search"
          aria-label={t("meetings.search.label")}
          placeholder={t("meetings.search.label")}
          value={text}
          onChange={(e) => { moved.current += 1; setText(e.target.value); }}
          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        {text.trim() === "" && (
          <PluginHint className="-mt-2.5" link={t("meetings.pluginHint")} onOpen={openPluginPage} />
        )}
        <Filters
          sounds={added !== null} t={t} filters={filters} onFilters={onFilters} sort={sort} order={order} onSort={setSort} onOrder={setOrder}
          searching={searching} searchSort={searchSort} onSearchSort={onSearchSort}
        />
        {content}
      </div>
      {!down && <IndexLine t={t} status={status} progress={progress} disabled={scanning || paused || progress !== null} onRebuild={rebuild} onOpenFolder={openFolder} />}
    </div>
  );
}
