// The filter bar: native controls, each with its label above it, except the two tick boxes, whose label sits beside them.
import type { MessageKey, Translate } from "@/shell/services";
import { kindKey } from "../lib/format";
import type { Kind } from "../lib/types";
import type { FilterState, ListSort, Order, SearchSort } from "../lib/params";
import { WHOSE, type Whose } from "../lib/whose";

const WHOSE_WORDS: Record<Whose, MessageKey> = { mine: "meetings.whose.mine", team: "meetings.whose.team", all: "meetings.whose.all" };

const LABEL = " text-xs font-medium text-muted-foreground";
const CONTROL =
  "h-8 w-full rounded-md border border-input bg-background px-2 text-[13px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const LENGTHS: Array<[FilterState["length"], MessageKey]> = [
  ["any", "meetings.filters.lengthAny"], ["short", "meetings.filters.lengthShort"],
  ["medium", "meetings.filters.lengthMedium"], ["long", "meetings.filters.lengthLong"],
];
const kinds = (sounds: boolean): Array<["any" | Kind, MessageKey]> => [
  ["any", "meetings.filters.kindAny"], ["live", "meetings.kind.live"],
  ["upload", kindKey("upload", sounds)], ["link", "meetings.kind.link"],
];
const SORTS: Array<[ListSort, MessageKey]> = [
  ["date", "meetings.sort.date"], ["length", "meetings.sort.length"], ["images", "meetings.sort.images"],
];
const SEARCH_SORTS: Array<[SearchSort, MessageKey]> = [
  ["relevance", "meetings.sort.relevance"], ["date", "meetings.sort.date"],
];
const ORDERS: Record<ListSort, [MessageKey, MessageKey]> = {
  date: ["meetings.sort.newest", "meetings.sort.oldest"],
  length: ["meetings.sort.longest", "meetings.sort.shortest"],
  images: ["meetings.sort.mostImages", "meetings.sort.fewestImages"],
};

function Field({ label, width, children }: { label: string; width: string; children: React.ReactNode }) {
  return (
    <label className={`flex flex-col gap-1 ${width}`}>
      <span className={LABEL}>{label}</span>
      {children}
    </label>
  );
}

function Box({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex h-8 items-center gap-2 text-[13px] text-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Filters({
  sounds = false, t, filters, onFilters, sort, order, onSort, onOrder, searching, searchSort, onSearchSort, whose, onWhose,
}: {
  /** Whose meetings show; the select is drawn only when both are given (the team's meetings show). */
  whose?: Whose;
  onWhose?: (w: Whose) => void;
  /** Recordings can be added here, so an uploaded one has its own name. */
  sounds?: boolean;
  t: Translate;
  filters: FilterState;
  onFilters: (next: FilterState) => void;
  sort: ListSort;
  order: Order;
  onSort: (s: ListSort) => void;
  onOrder: (o: Order) => void;
  searching: boolean;
  searchSort: SearchSort;
  onSearchSort: (s: SearchSort) => void;
}) {
  const set = (patch: Partial<FilterState>) => onFilters({ ...filters, ...patch });
  return (
    <div role="group" aria-label={t("meetings.filters.label")} className="flex flex-col gap-2 border-b border-border/70 pb-4">
      <div className="flex flex-wrap items-end gap-3">
        {whose !== undefined && onWhose !== undefined && (
          <Field label={t("meetings.whose.label")} width="w-[132px]">
            <select className={CONTROL} value={whose} onChange={(e) => onWhose(e.target.value as Whose)}>
              {WHOSE.map((w) => <option key={w} value={w}>{t(WHOSE_WORDS[w])}</option>)}
            </select>
          </Field>
        )}
        <Field label={t("meetings.filters.from")} width="w-[132px]">
          <input type="date" className={CONTROL} value={filters.from} onChange={(e) => set({ from: e.target.value })} />
        </Field>
        <Field label={t("meetings.filters.to")} width="w-[132px]">
          <input type="date" className={CONTROL} value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </Field>
        <Field label={t("meetings.filters.length")} width="w-[136px]">
          <select className={CONTROL} value={filters.length} onChange={(e) => set({ length: e.target.value as FilterState["length"] })}>
            {LENGTHS.map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
        </Field>
        <Field label={t("meetings.filters.kind")} width="w-[150px]">
          <select className={CONTROL} value={filters.kind} onChange={(e) => set({ kind: e.target.value as FilterState["kind"] })}>
            {kinds(sounds).map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
          </select>
        </Field>
        <div className="ml-auto flex items-end gap-3">
          {searching ? (
            <Field label={t("meetings.sort.label")} width="w-32">
              <select className={CONTROL} value={searchSort} onChange={(e) => onSearchSort(e.target.value as SearchSort)}>
                {SEARCH_SORTS.map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
              </select>
            </Field>
          ) : (
            <>
              <Field label={t("meetings.sort.label")} width="w-32">
                <select className={CONTROL} value={sort} onChange={(e) => onSort(e.target.value as ListSort)}>
                  {SORTS.map(([v, k]) => <option key={v} value={v}>{t(k)}</option>)}
                </select>
              </Field>
              <Field label={t("meetings.sort.order")} width="w-[132px]">
                <select className={CONTROL} value={order} onChange={(e) => onOrder(e.target.value as Order)}>
                  <option value="desc">{t(ORDERS[sort][0])}</option>
                  <option value="asc">{t(ORDERS[sort][1])}</option>
                </select>
              </Field>
            </>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-5">
        <Box label={t("meetings.filters.photos")} checked={filters.photos} onChange={(photos) => set({ photos })} />
        <Box label={t("meetings.filters.screenshots")} checked={filters.screenshots} onChange={(screenshots) => set({ screenshots })} />
      </div>
    </div>
  );
}
