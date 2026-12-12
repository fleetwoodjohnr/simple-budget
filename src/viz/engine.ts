// The engine Simple Viz dashboards run on inside Simple Budget: DuckDB compiled to WebAssembly, in a worker of this
// window. It holds only the tables a dashboard reads, copied in from the same data the rest of the app shows. It's
// sealed at boot: no files, no network, no extensions beyond the two bundled with the app (json for the SQL gate, icu
// for today's date in your time zone), and the settings are locked. Locking the budget ends the worker, and the data
// with it.

import * as duckdb from "@duckdb/duckdb-wasm";
import wasmUrl from "@duckdb/duckdb-wasm/dist/duckdb-base.wasm?url";
import workerUrl from "@duckdb/duckdb-wasm/dist/duckdb-browser-base.worker.js?url";
import {
  Bool,
  Float64,
  Int64,
  Table,
  Utf8,
  vectorFromArray,
  type DataType,
} from "apache-arrow";
import { MACROS } from "simple-viz-to-budget-core/calc/macros";
import {
  STAGE,
  checkBudgetTable,
  finishSelect,
  stageRow,
  type LinkType,
} from "simple-viz-to-budget-core/link";
import { asTextSql, numberCells } from "simple-viz-to-budget-core/query/result";

export type Value = string | number | boolean | null;
export interface Result {
  columns: { name: string; type: string }[];
  rows: Value[][];
}

let engine: Promise<{
  db: duckdb.AsyncDuckDB;
  conn: duckdb.AsyncDuckDBConnection;
  worker: Worker;
}> | null = null;
let boots = 0;

/** Changes whenever a new engine starts (an empty one): what was loaded into the previous one is gone. */
export const generation = () => boots;

const qi = (x: string) => `"${x.replace(/"/g, '""')}"`;

/** Times a step of starting the engine (read by e2e/perf.py). */
async function step<T>(name: string, p: Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await p;
  } finally {
    performance.measure(`viz-engine ${name}`, { start });
  }
}

async function boot() {
  boots++;
  const worker = new Worker(workerUrl);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  try {
    await step("instantiate", db.instantiate(wasmUrl));
    const conn = await db.connect();
    // Extensions are served by the app itself, from its own origin (scripts/fetch-duckdb-ext.mjs).
    await conn.query(
      `SET custom_extension_repository=${sqlText(new URL("duckdb-ext", location.href).href)}`,
    );
    await step("load json", conn.query("LOAD json"));
    await step("load icu", conn.query("LOAD icu"));
    // "Today" is today here, as in Simple Viz (which uses the computer's time zone).
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await conn
      .query(`SET TimeZone=${sqlText(zone || "UTC")}`)
      .catch(() => conn.query("SET TimeZone='UTC'"));
    for (const s of [
      "SET autoinstall_known_extensions=false",
      "SET autoload_known_extensions=false",
      "SET enable_external_access=false",
      "SET lock_configuration=true",
    ])
      await conn.query(s);
    // Tableau-style functions calculated fields use (ZN, IIF, COUNTD, DATEADD…), as Simple Viz defines them.
    await step(
      "macros",
      (async () => {
        for (const m of MACROS) await conn.query(m.sql);
      })(),
    );
    return { db, conn, worker };
  } catch (e) {
    worker.terminate();
    throw e;
  }
}

const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;

function get() {
  engine ??= boot();
  engine.catch(() => (engine = null));
  return engine;
}

/** Ends the engine and drops every table it held (the budget locked, or the window is going away). */
export async function close() {
  const e = engine;
  engine = null;
  if (e) (await e.catch(() => null))?.worker.terminate();
}

const ARROW: Record<(typeof STAGE)[LinkType], () => DataType> = {
  VARCHAR: () => new Utf8(),
  BIGINT: () => new Int64(),
  DOUBLE: () => new Float64(),
  BOOLEAN: () => new Bool(),
};

/** Replaces one table with a dataset's rows, as Simple Budget serves them over the link and with the same rules
 *  Simple Viz loads them by (simple-viz-to-budget-core/link): staged, then copied with their final types. */
export async function loadTable(
  name: string,
  columns: { name: string; type: string }[],
  rows: unknown[][],
) {
  const { conn } = await get();
  const t = checkBudgetTable({ ref: name, columns, rows });
  const staged = rows.map((r) => stageRow(t, r));
  const vectors = Object.fromEntries(
    t.columns.map((c, i) => {
      const type = ARROW[STAGE[c.type]]();
      const values = staged.map((r) => r[i]);
      return [
        c.name,
        vectorFromArray(
          type instanceof Int64
            ? values.map((v) => (v === null ? null : BigInt(v as number)))
            : values,
          type,
        ),
      ];
    }),
  );
  const stage = `__load_${name}`;
  await step(
    `insert ${name}`,
    conn.insertArrowTable(new Table(vectors), { name: stage, create: true }),
  );
  try {
    await conn.query(
      `CREATE OR REPLACE TABLE ${qi(name)} AS ${finishSelect(t, qi(stage))}`,
    );
  } finally {
    await conn.query(`DROP TABLE IF EXISTS ${qi(stage)}`);
  }
}

/** One query's rows, at most limit of them, in the shapes Simple Viz's engine gives (simple-viz-to-budget-core/query/result). */
export async function query(sql: string, limit: number): Promise<Result> {
  const { conn } = await get();
  const described = (await conn.query(`DESCRIBE ${sql}`))
    .toArray()
    .map((r) => r.toJSON() as { column_name: string; column_type: string });
  const columns = described.map((d) => ({
    name: d.column_name,
    type: d.column_type,
  }));
  const t = await conn.query(asTextSql(sql, columns, limit));
  const vectors = columns.map((_, i) => t.getChildAt(i)!);
  const rows: Value[][] = [];
  for (let r = 0; r < t.numRows; r++)
    rows.push(vectors.map((v) => v.get(r) as Value));
  return { columns, rows: numberCells(columns, rows) };
}

/** Runs one statement of the app's own (loading, views); never SQL from a package that the gate hasn't passed. */
export async function exec(sql: string) {
  const { conn } = await get();
  await conn.query(sql);
}

/** A query's columns, without running it. */
export async function columns(
  sql: string,
): Promise<{ name: string; type: string }[]> {
  const { conn } = await get();
  return (await conn.query(`DESCRIBE ${sql}`)).toArray().map((r) => {
    const d = r.toJSON() as { column_name: string; column_type: string };
    return { name: d.column_name, type: d.column_type };
  });
}

/** Starts the engine ahead of need (after unlocking), so the first dashboard opens without waiting for it. */
export function warm() {
  void get().catch(() => {});
}

/** The first value of a query as text: what the shared SQL gate parses statements with. */
export async function scalar(sql: string): Promise<string> {
  const { conn } = await get();
  return String((await conn.query(sql)).getChildAt(0)?.get(0));
}
