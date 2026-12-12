// The engine Simple Budget shares with Simple Viz (simple-viz-to-budget-core) runs here as it does there: one chart
// compiles to the same SQL, and a dashboard package is checked by the same rules.
import { describe, expect, it } from "vitest";
import { compileQuery } from "simple-viz-to-budget-core/query/compile";
import { parsePackage } from "simple-viz-to-budget-core/package/index";

describe("shared core", () => {
  it("compiles a chart over a Budget dataset", () => {
    const q = compileQuery({
      chart: { dataset: "transactions", type: "bar", enc: { x: [{ field: "category" }], y: [{ field: "amount", agg: "sum" }], detail: [], tooltip: [] }, filters: [], options: {} },
      columns: [{ name: "category", type: "VARCHAR" }, { name: "amount", type: "DECIMAL(18,2)" }],
      calcs: [],
    });
    expect(q.sql).toMatch(/FROM "transactions"/);
    expect(q.sql).toMatch(/sum\("amount"\)/i);
  });

  it("refuses a package that isn't a dashboard package", () => {
    expect(() => parsePackage(JSON.stringify({ format: "something-else" }))).toThrow();
  });
});
