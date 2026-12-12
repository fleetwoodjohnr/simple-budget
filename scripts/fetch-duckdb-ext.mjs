// Downloads the DuckDB extensions Simple Budget's dashboard engine loads into public/duckdb-ext/, so the app serves
// them from its own origin: nothing is fetched at runtime. json: the SQL gate parses statements with it. icu: the
// current date in your time zone (relative date filters, TODAY()), as in Simple Viz. Each file must match the SHA-256
// pinned here, for the exact @duckdb/duckdb-wasm version installed.
//   node scripts/fetch-duckdb-ext.mjs        (runs after npm install)
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// After upgrading @duckdb/duckdb-wasm: set its version, the DuckDB version it bundles (SELECT version()), and each
// new file's hash, from https://extensions.duckdb.org/<duckdb>/wasm_eh/<name>.duckdb_extension.wasm.
const PIN = {
  wasm: "1.33.1-dev129.0",
  duckdb: "v2.0.1",
  sha256: {
    json: "01a1b18983a3515e606863c8cf284ec9ee988e7a7f578dbd1ef9c83c5b096389",
    icu: "3a180a5c2948c7a6d84e1afa3c9cb2df1c0f5b58e39262e5483e7688f301b110",
  },
};

const root = path.resolve(import.meta.dirname, "..");
const installed = JSON.parse(readFileSync(path.join(root, "node_modules/@duckdb/duckdb-wasm/package.json"), "utf8")).version;
if (installed !== PIN.wasm) throw new Error(`@duckdb/duckdb-wasm is ${installed}, but scripts/fetch-duckdb-ext.mjs pins ${PIN.wasm}: update the pin.`);

const sha = (b) => createHash("sha256").update(b).digest("hex");
for (const [name, hash] of Object.entries(PIN.sha256)) {
  const rel = `${PIN.duckdb}/wasm_eh/${name}.duckdb_extension.wasm`;
  const file = path.join(root, "public/duckdb-ext", rel);
  if (existsSync(file) && sha(readFileSync(file)) === hash) continue;
  const res = await fetch(`https://extensions.duckdb.org/${rel}`, { headers: { "user-agent": "simple-budget-build" } });
  if (!res.ok) throw new Error(`${name} extension: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (sha(body) !== hash) throw new Error(`${name} extension: SHA-256 ${sha(body)} doesn't match the pin`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  console.log(`fetched ${rel}`);
}
