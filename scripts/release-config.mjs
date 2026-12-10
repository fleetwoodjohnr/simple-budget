// Prints the release-only Tauri config: the updater with the public key in src-tauri/updater.pub
// (committed once the release key exists), updater artifacts, and ad-hoc signing on macOS.
// Builds made without it have no updater at all.
import { readFileSync } from 'node:fs'
let pubkey
try {
  pubkey = readFileSync(process.argv[2] ?? 'src-tauri/updater.pub', 'utf8').trim()
} catch {
  throw new Error('src-tauri/updater.pub is missing: create the release signing key first (BUILDING.md).')
}
if (!pubkey) throw new Error('src-tauri/updater.pub is empty')
process.stdout.write(
  JSON.stringify({
    bundle: { createUpdaterArtifacts: true, macOS: { signingIdentity: '-' } },
    plugins: { updater: { pubkey, endpoints: [], requireSignedVersion: true } },
  }) + '\n'
)
