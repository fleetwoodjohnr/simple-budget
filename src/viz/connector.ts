// The data behind the dashboard on screen. The Simple Budget tables its package reads are loaded into the engine from
// the app's own data, the same tables the link serves Simple Viz, so the figures match; a table is loaded again only
// when its rows change. The package's datasets become views over them.

import type { Connector } from "simple-viz-to-budget-core/react/context";
import { packageSqlRules, type DashboardPackage } from "simple-viz-to-budget-core/package/index";
import { sqlProblems } from "simple-viz-to-budget-core/sql/gate";
import type { GateRules } from "simple-viz-to-budget-core/sql/ast";
import type { RelationInfo } from "simple-viz-to-budget-core/types/engine";
import { context } from "../app/suite";
import type { Data } from "../app/store";
import { fingerprints, read } from "../lib/suite";
import * as E from "./engine";

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

let generation = -1;
/** What the current engine holds: each table's fingerprint, and whose datasets the views are. */
let loaded = new Map<string, string>();
let views = "";
/** What the dashboard on screen may read: its tables and datasets, nothing else (every query is checked again). */
let rules: GateRules | null = null;

/** Brings the engine up to date for a package; `changed` says whether charts must query again. */
export async function prepare(pkg: DashboardPackage, data: Data): Promise<{ relations: RelationInfo[]; changed: boolean }> {
  const ctx = await context(data);
  await E.exec("SELECT 1"); // boots the engine, so the generation below is the one that will hold the tables
  if (generation !== E.generation()) {
    generation = E.generation();
    loaded = new Map();
    views = "";
  }
  let changed = false;
  rules = packageSqlRules(pkg);
  const names = pkg.requires.tables.map((t) => t.name);
  const fps = fingerprints(ctx, names);
  for (const n of names) {
    if (!fps[n]) throw new Error(`Simple Budget has no table named ${n}.`);
    if (loaded.get(n) === fps[n]) continue;
    const t = read(ctx, n, 0, Infinity);
    await E.loadTable(n, t.columns, t.rows);
    loaded.set(n, fps[n]);
    changed = true;
  }
  // Datasets: SQL the gate passed when the package was saved (checkPackage), over the tables above.
  const key = `${pkg.id}@${pkg.revision}`;
  if (views !== key) {
    for (const d of pkg.datasets) await E.exec(`CREATE OR REPLACE VIEW ${qi(d.name)} AS ${d.sql}`);
    views = key;
    changed = true;
  }
  const relations: RelationInfo[] = [];
  for (const n of names) relations.push({ name: n, kind: "live", columns: await E.columns(`SELECT * FROM ${qi(n)}`) });
  for (const d of pkg.datasets) relations.push({ name: d.name, kind: "dataset", columns: await E.columns(`SELECT * FROM ${qi(d.name)}`) });
  return { relations, changed };
}

const TIMEOUT = 30_000;

export const connector: Connector = {
  query(sql, { limit }) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("This chart took too long to compute.")), TIMEOUT)));
    // Each query through the gate, as Simple Viz's engine does: one SELECT over the dashboard's own tables.
    const run = async () => {
      const bad = rules ? await sqlProblems(sql, E.scalar, rules) : ["No dashboard is open."];
      if (bad.length) throw new Error(bad.join(" "));
      return E.query(sql, limit ?? 20_001);
    };
    const done = Promise.race([run(), late]).finally(() => clearTimeout(timer));
    // ponytail: queries on the engine's one connection run in turn and can't be stopped midway; a chart ignores an
    // answer it no longer waits for. A second connection per chart would allow real cancel if a dashboard needs it.
    return { done, cancel: () => {} };
  },
};
