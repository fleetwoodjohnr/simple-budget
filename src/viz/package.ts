// A dashboard package (.simpleviz) checked by every rule before Simple Budget keeps it, whether it comes from Simple
// Viz over the link or from a file: the shared core's checks, its SQL through the gate on this app's engine, the
// engine version, and the tables it reads against the ones Simple Budget has.

import { checkPackageSql, compat, ENGINE_VERSION, mapFields, parsePackage, type DashboardPackage, type MissingField } from "simple-viz-to-budget-core/package/index";
import { context } from "../app/suite";
import { get } from "../app/store";
import { api } from "../lib/ipc";
import { DATASET_NAMES, describe } from "../lib/suite";
import * as E from "./engine";

export interface Checked {
  pkg: DashboardPackage;
  /** Parts left out, for the person to know (unsafe links, missing references). */
  problems: string[];
  /** Tables or columns Simple Budget doesn't have under the names the package uses (a mapping can fix them). */
  missing: MissingField[];
}

/** Checks a package; throws a message for people when it can't be kept. */
export async function checkPackage(text: string, offered: { name: string; columns: { name: string; type: string }[] }[]): Promise<Checked> {
  const { pkg, problems } = parsePackage(text);
  const blocking = compat(pkg, ENGINE_VERSION);
  const clash = pkg.datasets.filter((d) => DATASET_NAMES.includes(d.name.toLowerCase())).map((d) => `The dataset “${d.name}” has the name of a Simple Budget table. Rename it in Simple Viz and publish again.`);
  blocking.push(...clash, ...(await checkPackageSql(pkg, E.scalar)));
  if (blocking.length) throw new Error(blocking.join(" "));
  return { pkg, problems, missing: mapFields(pkg, offered) };
}

/** What a package needs that Simple Budget lacks, in a sentence. */
export function missingMessage(missing: MissingField[]): string {
  return missing
    .slice(0, 5)
    .map((m) => (m.column ? `Simple Budget’s ${m.table} table has no column ${m.column}.` : `Simple Budget has no table named ${m.table}.`))
    .join(" ");
}

/**
 * Imports a .simpleviz file as a dashboard of this profile (named `name`), returning its id. A file of a dashboard
 * already here comes in as a copy, so nothing is replaced. What it reads must be among Simple Budget's tables.
 */
export async function importPackage(text: string, name: string): Promise<{ id: string; problems: string[] }> {
  const data = get().data;
  if (!data) throw new Error("Unlock Simple Budget to import a dashboard.");
  const { pkg, problems, missing } = await checkPackage(text, describe(await context(data)).datasets);
  if (missing.length) throw new Error(`${missingMessage(missing)} This dashboard was made for another version of Simple Budget.`);
  const body = (id: string) => JSON.stringify({ ...pkg, id, name: name.trim() || pkg.name, revision: 1, baseRevision: undefined, placement: undefined });
  let r = await api.vizSave(body(pkg.id), null);
  if ("conflict" in r) r = await api.vizSave(body(crypto.randomUUID()), null);
  if ("conflict" in r) throw new Error("This dashboard couldn’t be imported. Try again.");
  return { id: r.saved.id, problems };
}
