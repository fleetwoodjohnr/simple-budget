// A Simple Budget dashboard as a Simple Viz dashboard package, for "Open in Simple Viz": each chart over the same
// table the link serves (same column names), calculated fields in Simple Viz's formula language, notes as text.
// What has no equivalent is listed in the report, never dropped silently.

import { ENGINE_VERSION, PACKAGE_FORMAT, PACKAGE_SCHEMA, type DashboardPackage } from "simple-viz-to-budget-core/package/index";
import type { CalcField, Chart, ChartFilter, FieldRef } from "simple-viz-to-budget-core/types/charts";
import type { DashItem } from "simple-viz-to-budget-core/types/dashboards";
import { type Node, parse } from "../lib/calc";
import { type ChartSpec, type Dashboard, parseDashboard } from "../lib/dashboard";
import { type CalcDef, PRESETS, type Range } from "../lib/query";
import { type Ctx, type FieldDef, type Source, SOURCES } from "../lib/sources";
import { columnName as cn } from "../lib/suite";

const TYPES: Record<string, string> = { bar: "bar", stacked: "bar", hbar: "bar", line: "line", area: "area", pie: "pie", donut: "pie", scatter: "scatter", waterfall: "waterfall", treemap: "treemap", heatmap: "heatmap", calendar: "calendar", sankey: "sankey", kpi: "kpi", gauge: "gauge", progress: "gauge", table: "table", pivot: "crosstab", histogram: "histogram" };
/** Simple Budget's grid (src/app/dashgrid.tsx): 12 columns, rows of 64 px with 12 px gaps. */
const COL_PX = 100;
const ROW_PX = 76;

class Unsupported extends Error {}
const FORMAT = { money: "$#,##0.00", percent: '0.0"%"' } as const;
/** Marks a formula that reads a balance (a field whose value is its last one in a period). */
const LAST = "\u0000last";

const str = (s: string) => `'${s.replace(/'/g, "''")}'`;
const field = (src: Source, name: string): FieldDef | undefined => src.fields.find((f) => f.label.toLowerCase() === name.toLowerCase() || f.id === name);

/** A Simple Budget formula in Simple Viz's language, aggregated as Simple Budget evaluates it (per group). */
function formula(n: Node, src: Source, calcs: CalcDef[], used: Set<string>): string {
  const go = (x: Node): string => formula(x, src, calcs, used);
  const agg = (fn: string, x: Node | undefined) => {
    const f = x?.t === "field" ? field(src, x.name) : undefined;
    if (!f) throw new Unsupported(`${fn} needs a field`);
    return `${fn}([${cn(f.id)}])`;
  };
  switch (n.t) {
    case "lit":
      return n.v === null ? "NULL" : typeof n.v === "string" ? str(n.v) : typeof n.v === "boolean" ? (n.v ? "TRUE" : "FALSE") : String(n.v);
    case "field": {
      const f = field(src, n.name);
      if (f) {
        // [Field] is the field's total for the group, with its own aggregation. A balance (last value) is a sum
        // over the rows of one date: the chart keeps those (see LAST below).
        if (f.agg === "last") used.add(LAST);
        return `${f.agg === "last" ? "SUM" : (f.agg ?? "sum").toUpperCase()}([${cn(f.id)}])`;
      }
      const other = calcs.find((c) => c.source === src.id && c.name.toLowerCase() === n.name.toLowerCase());
      if (!other) throw new Unsupported(`there’s no field called [${n.name}]`);
      used.add(other.id);
      return `[${other.name}]`;
    }
    case "un":
      return n.op === "NOT" ? `(NOT ${go(n.a)})` : `(-${go(n.a)})`;
    case "bin":
      return `(${go(n.a)} ${n.op === "&" ? "||" : n.op} ${go(n.b)})`;
    case "call": {
      const a = n.args;
      switch (n.fn) {
        case "SUM":
        case "AVG":
        case "MEDIAN":
        case "COUNTD":
          return agg(n.fn, a[0]);
        case "COUNT":
          return a[0] ? agg("COUNT", a[0]) : "COUNT(*)";
        case "MIN":
        case "MAX":
          return a.length === 1 ? agg(n.fn, a[0]) : `${n.fn === "MIN" ? "LEAST" : "GREATEST"}(${a.map(go).join(", ")})`;
        case "IF":
          return `(CASE WHEN ${go(a[0])} THEN ${go(a[1])}${a[2] ? ` ELSE ${go(a[2])}` : ""} END)`;
        case "IFNULL":
          return `IFNULL(${go(a[0])}, ${go(a[1])})`;
        case "ISNULL":
          return `(${go(a[0])} IS NULL)`;
        case "TODAY":
          return "TODAY()";
        case "YEAR":
        case "MONTH":
        case "DAY":
          return `${n.fn}(${go(a[0])})`;
        case "DATEDIFF":
          return `DATEDIFF(${go(a[0])}, ${go(a[1])}, ${go(a[2])})`;
        case "MONTHS":
        case "DAYS": {
          if (!src.date) throw new Unsupported(`${n.fn}() needs a date`);
          return n.fn === "DAYS" ? `COUNTD([${cn(src.date)}])` : `COUNTD(DATETRUNC('month', [${cn(src.date)}]))`;
        }
        case "ABS":
        case "ROUND":
        case "FLOOR":
        case "CEILING":
        case "SQRT":
        case "POWER":
          return `${n.fn}(${a.map(go).join(", ")})`;
        case "MOD":
          return `(${go(a[0])} % ${go(a[1])})`;
      }
      throw new Unsupported(`Simple Viz has no ${n.fn}()`);
    }
  }
}

/** The date range as a filter on the table's date (null: all of it). */
function rangeFilter(r: Range, date: string, report: (m: string) => void, where: string): ChartFilter | null {
  const rel = (n: number, unit: "month" | "year", includeCurrent: boolean): ChartFilter => ({ id: `range`, field: date, op: "relative", relative: { n, unit, includeCurrent } });
  switch (r.preset) {
    case "all":
      return null;
    case "this_month":
      return rel(1, "month", true);
    case "last_month":
      return rel(1, "month", false);
    case "last_3":
    case "last_6":
    case "last_12":
      return rel(Number(r.preset.slice(5)), "month", true);
    case "this_year":
      return rel(1, "year", true);
    case "last_year":
      return rel(1, "year", false);
    case "custom":
      return { id: "range", field: date, op: "between", min: r.from ?? null, max: r.to ?? null };
    case "next_30":
      report(`${where}: “Next 30 days” has no equivalent; it shows all dates.`);
      return null;
  }
}

function chartOf(spec: ChartSpec, id: string, d: Dashboard, calcs: CalcDef[], out: { calcs: Map<string, CalcField> }, report: (m: string) => void): Chart | null {
  const where = `“${spec.title || "Untitled chart"}”`;
  const src = SOURCES.find((s) => s.id === spec.query.source);
  const type = TYPES[spec.type];
  if (!src || !type) {
    report(`${where} was left out: Simple Viz has no ${src ? `${spec.type} chart` : `table ${spec.query.source}`}.`);
    return null;
  }
  const q = spec.query;
  const dims: FieldRef[] = q.dims.flatMap((x) => (field(src, x.field) ? [{ field: cn(x.field), ...(x.grain ? { grain: x.grain } : {}) }] : []));
  const measures: FieldRef[] = [];
  let balances = false;
  for (const m of q.measures) {
    if (m.field.startsWith("calc:")) {
      const def = calcs.find((c) => `calc:${c.id}` === m.field);
      if (!def) continue;
      try {
        const used = new Set<string>([def.id]);
        const add = (c: CalcDef) => out.calcs.set(c.id, { id: `budget-${c.id}`, dataset: src.id, name: c.name, formula: formula(parse(c.expr), src, calcs, used) });
        add(def);
        for (const other of used) if (other !== LAST && !out.calcs.has(other)) add(calcs.find((c) => c.id === other)!);
        if (used.has(LAST)) balances = true;
        measures.push({ field: def.name, agg: "none", ...(def.format === "number" ? {} : { format: FORMAT[def.format] }) });
      } catch (e) {
        report(`${where}: the calculated field “${def.name}” was left out (${e instanceof Unsupported ? e.message : "it can’t be read"}).`);
      }
      continue;
    }
    const f = field(src, m.field);
    const agg = m.agg ?? f?.agg ?? "sum";
    if (!f) continue;
    if (agg === "last") balances = true;
    measures.push({ field: cn(f.id), agg: agg === "last" ? "sum" : agg, ...(f.type === "money" && agg !== "count" && agg !== "countd" ? { format: FORMAT.money } : {}) });
  }
  // Balances are a value on each date (each account's at every month end, and today): their last value in a period
  // is their sum over the rows of its last date. By day, week or month there's one such date per group; with no
  // date at all, the latest one. A quarter or a year would add up several month ends.
  const dateDim = dims.find((x) => src.date && x.field === cn(src.date));
  if (balances && dateDim && (dateDim.grain === "quarter" || dateDim.grain === "year")) {
    report(`${where} was left out: balances by ${dateDim.grain} (each ${dateDim.grain}’s last balance) have no equivalent in Simple Viz; by month they do.`);
    return null;
  }
  if (!measures.length && type !== "table") {
    report(`${where} was left out: none of its values can be shown in Simple Viz.`);
    return null;
  }
  const money = (fid: string) => field(src, fid)?.type === "money";
  const filters: ChartFilter[] = q.filters.flatMap((f, i): ChartFilter[] => {
    if (!field(src, f.field)) return [];
    const id = `f${i}`;
    const name = cn(f.field);
    if (f.op === "in" || f.op === "not_in") return [{ id, field: name, op: f.op, values: f.values ?? [] }];
    if (f.op === "contains") return [{ id, field: name, op: "contains", values: [String(f.value ?? "")] }];
    const v = typeof f.value === "number" && money(f.field) ? f.value / 100 : (f.value ?? null);
    return [{ id, field: name, op: f.op, ...(f.op === "gte" ? { min: v as number | string | null } : { max: v as number | string | null }) }];
  });
  // The dashboard's own dates and account and category choices replace or add to the chart's.
  const range = src.date ? rangeFilter(d.range ?? q.range, cn(src.date), report, where) : null;
  if (range) filters.push(range);
  if (d.accounts.length && field(src, "account")) filters.push({ id: "accounts", field: "account", op: "in", values: d.accounts });
  if (d.categories.length && field(src, "category")) filters.push({ id: "categories", field: "category", op: "in", values: d.categories });
  if ((d.compare ?? q.compare ?? "none") !== "none") report(`${where}: the comparison with another period has no equivalent and was left out.`);
  if (balances && !dateDim && src.date) filters.push({ id: "latest", field: cn(src.date), op: "top", top: { n: 1, by: { field: cn(src.date), agg: "max" } } });
  if (q.limit && dims[0] && measures[0]) filters.push({ id: "top", field: dims[0].field, op: "top", top: { n: q.limit, by: measures[0] } });

  const pie = type === "pie";
  const enc =
    type === "kpi" || type === "gauge"
      ? { x: [], y: measures.slice(0, 1), tooltip: measures.slice(1), detail: [] }
      : pie
        ? { x: [], y: measures.slice(0, 1), color: dims[0], detail: [], tooltip: [] }
        : type === "treemap"
          ? { x: [], y: [], size: measures[0], detail: dims, tooltip: [] }
          : type === "heatmap"
            ? { x: dims.slice(0, 1), y: dims.slice(1, 2), color: measures[0], detail: [], tooltip: [] }
            : type === "table"
              ? { x: dims, y: measures, detail: [], tooltip: [] }
              : type === "crosstab"
                ? { y: dims.slice(0, 1), x: dims.slice(1), label: measures[0], detail: [], tooltip: [] }
                : type === "sankey"
                  ? { x: dims, y: measures.slice(0, 1), detail: [], tooltip: [] }
                  : { x: dims.slice(0, 1), y: measures, ...(dims[1] ? { color: dims[1] } : {}), detail: [], tooltip: [] };
  if (spec.type === "progress") report(`${where}: shown as a gauge (Simple Viz has no progress bar).`);
  const o = spec.options;
  return {
    id,
    name: spec.title || "Untitled chart",
    dataset: src.id,
    type,
    enc: enc as Chart["enc"],
    filters,
    options: {
      ...(o.labels ? { labels: true } : {}),
      ...(o.legend && o.legend !== "auto" ? { legend: o.legend } : {}),
      ...(o.smooth ? { smooth: true } : {}),
      ...(o.bins ? { bins: o.bins } : {}),
      ...(o.target && type === "gauge" ? { gauge: { min: 0, max: o.target } } : {}),
      ...(spec.type === "stacked" ? { stack: "stacked" as const } : {}),
      ...(spec.type === "hbar" ? { horizontal: true } : {}),
      ...(spec.type === "donut" ? { donut: true } : {}),
    },
    updatedAt: Date.now(),
  };
}

/** The package for a Simple Budget dashboard, and what didn't carry over (empty: everything did). */
export function nativeToPackage(name: string, d: Dashboard, calcs: CalcDef[], appVersion: string): { pkg: DashboardPackage; report: string[] } {
  const report: string[] = [];
  const say = (m: string) => report.includes(m) || report.push(m);
  const out = { calcs: new Map<string, CalcField>() };
  const charts: Chart[] = [];
  const items: DashItem[] = [];
  for (const t of d.tiles) {
    const pos = { x: t.x * COL_PX, y: t.y * ROW_PX, w: t.w * COL_PX, h: t.h * ROW_PX };
    if (t.chart) {
      const c = chartOf(t.chart, `c-${t.id}`, d, calcs, out, say);
      if (c) {
        charts.push(c);
        items.push({ id: t.id, kind: "chart", chartId: c.id, showTitle: true, ...pos });
      }
    } else if (t.text !== undefined) items.push({ id: t.id, kind: "text", text: t.text, ...pos });
    else if (t.visual) say(`“${t.visual.title}” (a chart file from Simple Viz) was left out: open its project in Simple Viz instead.`);
  }
  const tables = [...new Set(charts.map((c) => c.dataset))];
  const now = Date.now();
  const pkg: DashboardPackage = {
    format: PACKAGE_FORMAT,
    schemaVersion: PACKAGE_SCHEMA,
    id: crypto.randomUUID(),
    revision: 1,
    name,
    createdAt: now,
    updatedAt: now,
    app: { name: "Simple Budget", version: appVersion },
    engine: { version: ENGINE_VERSION, requires: ENGINE_VERSION },
    home: "main",
    dashboards: [{ id: "main", name, size: { mode: "fit", w: 1200, h: Math.max(640, ...items.map((i) => i.y + i.h)) }, items, actions: [{ id: "cross-filter", kind: "filter", source: "*", target: "*" }], updatedAt: now }],
    charts,
    calcs: [...out.calcs.values()],
    params: [],
    hierarchies: [],
    datasets: [],
    models: [],
    maps: [],
    requires: { source: "simple-budget", tables: tables.map((t) => ({ name: t, columns: [] })) },
  };
  return { pkg, report };
}

// ---------- "Add from Simple Budget" in Simple Viz (link requests dashboards.native and dashboards.convert) ----------

/** The date choices a chart added to Simple Viz can take (those with an equivalent there). */
export const RANGES = PRESETS.filter((p) => p.id !== "custom" && p.id !== "next_30" && p.id !== "all");

/** Simple Budget's dashboards with their charts, and the accounts, categories and dates a chart's filters can use. */
export function nativeList(docs: { id: string; name: string; body: unknown }[], ctx: Pick<Ctx, "accounts" | "categories">) {
  const dashboards = docs.flatMap((doc) => {
    const d = parseDashboard(doc.body);
    return d ? [{ id: doc.id, name: doc.name, charts: d.tiles.flatMap((t) => (t.chart ? [{ id: t.id, title: t.chart.title || "Untitled chart", type: t.chart.type }] : [])) }] : [];
  });
  return {
    dashboards,
    // As the dashboard's Filters dialog lists them.
    accounts: [...new Set(ctx.accounts.map((a) => a.name))].sort(),
    categories: [...new Set(ctx.categories.filter((c) => c.parentId === null).map((c) => c.name)), "Uncategorized"].sort(),
    ranges: RANGES,
  };
}

const names = (v: unknown, what: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 500 || !v.every((x) => typeof x === "string" && x.length <= 100)) throw new Error(`The chosen ${what} aren’t valid.`);
  return v.length ? v : undefined;
};

/**
 * A dashboard, or one of its charts (`tile`), as a package for Simple Viz. Filters chosen there (from another app, so
 * checked here) replace the dashboard's: accounts and categories when any are ticked, dates when `range` is given
 * (null: each chart's own). They become each chart's own filters, as the dashboard's do.
 */
export function convertNative(doc: { name: string; body: unknown }, tile: string | null, filters: unknown, calcs: CalcDef[], appVersion: string) {
  const d = parseDashboard(doc.body);
  if (!d) throw new Error("This dashboard is damaged.");
  const f = (filters && typeof filters === "object" ? filters : {}) as Record<string, unknown>;
  const accounts = names(f.accounts, "accounts");
  const categories = names(f.categories, "categories");
  if (f.range !== undefined && f.range !== null && !RANGES.some((r) => r.id === f.range)) throw new Error("The chosen dates aren’t valid.");
  const tiles = tile === null ? d.tiles : d.tiles.filter((t) => t.id === tile && t.chart);
  if (!tiles.length) throw new Error("That chart isn’t on this dashboard any more.");
  const picked: Dashboard = {
    ...d,
    tiles,
    accounts: accounts ?? d.accounts,
    categories: categories ?? d.categories,
    range: f.range === undefined ? d.range : f.range === null ? null : { preset: f.range as Range["preset"] },
  };
  const name = tile === null ? doc.name : tiles[0].chart!.title || doc.name;
  const { pkg, report } = nativeToPackage(name, picked, calcs, appVersion);
  return { body: JSON.stringify(pkg), report };
}
