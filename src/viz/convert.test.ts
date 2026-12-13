import { describe, expect, it } from "vitest";
import { compileCalc } from "simple-viz-to-budget-core/calc/compile";
import { parsePackage } from "simple-viz-to-budget-core/package/index";
import { BUILTIN_CALCS, TEMPLATES, type Dashboard } from "../lib/dashboard";
import { DATASET_COLUMNS } from "../lib/suite";
import { convertNative, nativeList, nativeToPackage } from "./convert";

describe("Open in Simple Viz", () => {
  it("converts every template: each chart carried over or reported, formulas Simple Viz compiles", () => {
    for (const t of TEMPLATES) {
      const d = t.make();
      const { pkg, report } = nativeToPackage(t.name, d, BUILTIN_CALCS, "0.4.0");
      expect(parsePackage(JSON.stringify(pkg)).problems, t.name).toEqual([]);
      // Each chart is carried over or said to be left out.
      const ids = new Set(pkg.charts.map((c) => c.id));
      for (const x of d.tiles) if (x.chart && !ids.has(`c-${x.id}`)) expect(report.some((m) => m.startsWith(`“${x.chart!.title}” was left out:`)), `${t.name}: ${x.chart.title}`).toBe(true);
      for (const c of pkg.calcs) {
        const compiled = compileCalc(c.formula, DATASET_COLUMNS[c.dataset], pkg.calcs);
        expect(compiled.kind, `${t.name}: ${c.name} = ${c.formula}`).toBe("aggregate");
        // core reads "IF (" as a function call (DuckDB's if(c, a, b)), not as IF … THEN
        expect(compiled.expr, c.formula).not.toMatch(/\bIF\s*\(/i);
      }
      // Every field is one of its table's columns, or a calculated field.
      for (const c of pkg.charts) {
        const names = new Set([...DATASET_COLUMNS[c.dataset], ...pkg.calcs.map((x) => x.name)]);
        const refs = [...Object.values(c.enc).flat(), ...c.filters].flatMap((r) => (r && typeof r === "object" && "field" in r ? [r.field] : []));
        for (const f of refs) expect(names.has(f), `${t.name}: ${c.name} reads ${f}`).toBe(true);
      }
    }
  });

  it("translates formulas, dates, filters and money", () => {
    const d: Dashboard = {
      tiles: [
        { id: "t1", x: 0, y: 0, w: 6, h: 4, chart: { type: "stacked", title: "Rate", options: {}, query: { source: "transactions", dims: [{ field: "date", grain: "month" }, { field: "category" }], measures: [{ field: "calc:savings_rate" }, { field: "calc:monthly_spending" }], filters: [{ field: "spending", op: "gte", value: 2500 }, { field: "merchant", op: "contains", value: "cafe" }], range: { preset: "last_6" }, limit: 5 } } },
        { id: "t2", x: 6, y: 0, w: 6, h: 2, text: "Notes stay notes" },
        { id: "t3", x: 0, y: 4, w: 6, h: 4, chart: { type: "line", title: "Balances", options: {}, query: { source: "balances", dims: [{ field: "date", grain: "year" }], measures: [{ field: "balance", agg: "last" }], filters: [], range: { preset: "all" } } } },
        { id: "t4", x: 6, y: 4, w: 3, h: 2, chart: { type: "kpi", title: "Net worth", options: {}, query: { source: "networth", dims: [], measures: [{ field: "net" }], filters: [], range: { preset: "all" } } } },
      ],
      range: null,
      compare: "prev_year",
      accounts: ["Checking"],
      categories: [],
    };
    const { pkg, report } = nativeToPackage("Mine", d, BUILTIN_CALCS, "0.4.0");
    expect(pkg.calcs.map((c) => [c.name, c.formula])).toEqual([
      ["Savings rate", "(CASE WHEN (SUM([income]) > 0) THEN (((SUM([income]) - SUM([spending])) / SUM([income])) * 100) ELSE NULL END)"],
      ["Average monthly spending", "(SUM([spending]) / COUNTD(DATETRUNC('month', [date])))"],
    ]);
    const c = pkg.charts[0];
    expect(c.enc.x).toEqual([{ field: "date", grain: "month" }]);
    expect(c.enc.color).toEqual({ field: "category" });
    expect(c.enc.y).toEqual([{ field: "Savings rate", agg: "none", format: '0.0"%"' }, { field: "Average monthly spending", agg: "none", format: "$#,##0.00" }]);
    expect(c.options.stack).toBe("stacked");
    expect(c.filters).toEqual([
      { id: "f0", field: "spending", op: "gte", min: 25 },
      { id: "f1", field: "merchant", op: "contains", values: ["cafe"] },
      { id: "range", field: "date", op: "relative", relative: { n: 6, unit: "month", includeCurrent: true } },
      { id: "accounts", field: "account", op: "in", values: ["Checking"] },
      { id: "top", field: "date", op: "top", top: { n: 5, by: c.enc.y[0] } },
    ]);
    expect(pkg.dashboards[0].items.map((i) => [i.kind, i.x, i.y, i.w, i.h])).toEqual([["chart", 0, 0, 600, 304], ["text", 600, 0, 600, 152], ["chart", 600, 304, 300, 152]]);
    expect(report).toEqual([
      "“Rate”: the comparison with another period has no equivalent and was left out.",
      "“Balances” was left out: balances by year (each year’s last balance) have no equivalent in Simple Viz; by month they do.",
      "“Net worth”: the comparison with another period has no equivalent and was left out.",
    ]);
    // Net worth now: its sum on the latest date.
    expect(pkg.charts[1].enc.y).toEqual([{ field: "net", agg: "sum", format: "$#,##0.00" }]);
    expect(pkg.charts[1].filters).toEqual([{ id: "latest", field: "date", op: "top", top: { n: 1, by: { field: "date", agg: "max" } } }]);
  });

  it("adds one chart with filters chosen in Simple Viz, and refuses bad ones", () => {
    const d = TEMPLATES[0].make();
    const tile = d.tiles.find((t) => t.chart?.query.source === "transactions")!;
    const doc = { name: "Overview", body: { ...d, accounts: ["Savings"] } };
    const one = (filters: unknown) => JSON.parse(convertNative(doc, tile.id, filters, BUILTIN_CALCS, "0.4.0").body);
    const pkg = one({ accounts: ["Checking"], range: "last_3" });
    expect(parsePackage(JSON.stringify(pkg)).problems).toEqual([]);
    expect(pkg.charts).toHaveLength(1);
    expect(pkg.name).toBe(tile.chart!.title);
    const f = pkg.charts[0].filters;
    expect(f.find((x: { id: string }) => x.id === "accounts").values).toEqual(["Checking"]);
    expect(f.find((x: { id: string }) => x.id === "range").relative).toEqual({ n: 3, unit: "month", includeCurrent: true });
    // Nothing chosen: the dashboard's own; null dates: the chart's own.
    expect(one({}).charts[0].filters.find((x: { id: string }) => x.id === "accounts").values).toEqual(["Savings"]);
    expect(one({ range: null }).charts[0].filters.some((x: { id: string }) => x.id === "range")).toBe(tile.chart!.query.range.preset !== "all");
    for (const bad of [{ accounts: "Checking" }, { accounts: [1] }, { categories: ["x".repeat(101)] }, { range: "next_30" }, { range: "drop table" }]) expect(() => one(bad), JSON.stringify(bad)).toThrow();
    expect(() => convertNative(doc, "nope", null, BUILTIN_CALCS, "0.4.0")).toThrow("isn’t on this dashboard");
    // The whole dashboard: every tile.
    expect(JSON.parse(convertNative(doc, null, null, BUILTIN_CALCS, "0.4.0").body).dashboards[0].items.length).toBeGreaterThan(1);
  });

  it("lists dashboards with their charts, and the filter choices", () => {
    const l = nativeList([{ id: "overview", name: "Overview", body: TEMPLATES[0].make() }, { id: "bad", name: "Bad", body: { nope: 1 } }], {
      accounts: [{ name: "Checking" }, { name: "Checking" }, { name: "Amex" }] as never,
      categories: [{ name: "Food", parentId: null }, { name: "Groceries", parentId: 1 }] as never,
    });
    expect(l.dashboards.map((x) => x.id)).toEqual(["overview"]);
    expect(l.dashboards[0].charts.length).toBe(TEMPLATES[0].make().tiles.filter((t) => t.chart).length);
    expect([l.accounts, l.categories]).toEqual([["Amex", "Checking"], ["Food", "Uncategorized"]]);
    expect(l.ranges.map((r) => r.id)).not.toContain("next_30");
  });
});
