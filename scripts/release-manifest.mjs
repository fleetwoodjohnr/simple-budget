// Checks every updater artifact's signature (and the version it was signed for), then writes the
// update feeds (beta.json always, latest.json for stable tags) and SHA256SUMS.
//   RELEASE_TAG=v1.2.3 GITHUB_REPOSITORY=owner/repo node scripts/release-manifest.mjs <artifacts dir>
// The artifacts dir holds one folder per build: linux-x86_64, linux-aarch64, windows-x86_64,
// windows-aarch64, darwin-universal, plus the Arch package, which is only checksummed.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFile, readdir, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** Verifies a Tauri (minisign) signature, its trusted comment, and the version it names. */
export function verifyArtifact(bytes, encodedSignature, encodedKey, expectedVersion) {
  const lines = Buffer.from(encodedSignature.trim(), 'base64').toString().trim().split('\n')
  const keyLines = Buffer.from(encodedKey.trim(), 'base64').toString().trim().split('\n')
  const sig = Buffer.from(lines[1] ?? '', 'base64')
  const key = Buffer.from(keyLines[1] ?? '', 'base64')
  if (sig.length !== 74 || key.length !== 42 || !sig.subarray(2, 10).equals(key.subarray(2, 10))) throw new Error('Invalid signing key or signature')
  const algorithm = sig.subarray(0, 2).toString()
  if (!['Ed', 'ED'].includes(algorithm)) throw new Error('Unsupported signature algorithm')
  const data = algorithm === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]), format: 'der', type: 'spki' })
  if (!verify(null, data, publicKey, sig.subarray(10))) throw new Error('Artifact signature verification failed')
  if (!lines[0]?.startsWith('untrusted comment: ') || !lines[2]?.startsWith('trusted comment: ') || key.subarray(0, 2).toString() !== 'Ed') throw new Error('Invalid minisign encoding')
  const globalSignature = Buffer.from(lines[3] ?? '', 'base64')
  const globalMessage = Buffer.concat([sig.subarray(10), Buffer.from(lines[2].slice(17))])
  if (globalSignature.length !== 64 || !verify(null, globalMessage, publicKey, globalSignature)) throw new Error('Trusted comment signature verification failed')
  const versions = lines[2].slice(17).split('\t').filter((f) => f.startsWith('version:'))
  if (versions.length !== 1 || versions[0].slice(8) !== expectedVersion) throw new Error('Signed artifact version does not match the release')
}

async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  return (await Promise.all(entries.map((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : path.join(dir, e.name))))).flat()
}

// Self-updating installers (signed, in the feed) and packages that are only checksummed.
const UPDATER = [['.app.tar.gz', 'app'], ['.AppImage', 'appimage'], ['.deb', 'deb'], ['.rpm', 'rpm'], ['-setup.exe', 'nsis'], ['.msi', 'msi']]
const PLAIN = ['.dmg', '.zip', '.pkg.tar.zst']

export async function manifest(root, tag, repository, pubkey) {
  if (!/^v\d+\.\d+\.\d+(-beta\.\d+)?$/.test(tag)) throw new Error('Expected a vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-beta.N tag')
  const version = tag.slice(1)
  const platforms = {}
  const sums = []
  const names = new Set()
  let dmgs = 0
  for (const file of await files(root)) {
    const original = path.basename(file)
    if (original.endsWith('.sig') || ['latest.json', 'beta.json', 'SHA256SUMS'].includes(original)) continue
    const kind = UPDATER.find(([ext]) => original.endsWith(ext))?.[1]
    if (!kind && !PLAIN.some((ext) => original.endsWith(ext))) continue
    const build = path.relative(root, file).split(path.sep)[0]
    // GitHub turns spaces in asset names into dots; name them that way so URLs and sums match.
    const name = (original.startsWith(`${build}-`) ? original : `${build}-${original}`).replaceAll(' ', '.')
    if (names.has(name)) throw new Error(`Duplicate asset: ${name}`)
    names.add(name)
    const bytes = await readFile(file)
    sums.push(`${createHash('sha256').update(bytes).digest('hex')}  ${name}`)
    if (original.endsWith('.dmg')) dmgs++
    const renamed = path.join(path.dirname(file), name)
    if (kind) {
      const signature = (await readFile(`${file}.sig`, 'utf8')).trim()
      verifyArtifact(bytes, signature, pubkey, version)
      if (file !== renamed) await rename(`${file}.sig`, `${renamed}.sig`)
      const [os, arch] = build.split('-')
      const archs = arch === 'universal' ? ['x86_64', 'aarch64'] : [arch]
      for (const a of archs) {
        // deb and rpm copies install their own package; plain `linux-<arch>` lets other copies learn about a new version.
        for (const key of [`${os}-${a}-${kind}`, ...(kind === 'appimage' ? [`${os}-${a}`] : [])]) {
          if (platforms[key]) throw new Error(`Duplicate target: ${key}`)
          platforms[key] = { signature, url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(name)}` }
        }
      }
    }
    if (file !== renamed) await rename(file, renamed)
  }
  // Betas have no MSI: WiX needs an all-numeric version.
  const expected = ['x86_64', 'aarch64'].flatMap((a) => [`linux-${a}-appimage`, `linux-${a}`, `linux-${a}-deb`, `linux-${a}-rpm`, `windows-${a}-nsis`, `darwin-${a}-app`]).concat(version.includes('-') ? [] : ['windows-x86_64-msi'])
  const missing = expected.filter((k) => !platforms[k])
  if (missing.length) throw new Error(`Incomplete targets, missing: ${missing.join(', ')}`)
  if (dmgs !== 1) throw new Error('Expected one macOS disk image')
  const feed = JSON.stringify({ version, notes: `Simple Budget ${tag}. See the release page for what changed.`, pub_date: new Date().toISOString(), platforms }, null, 2) + '\n'
  await writeFile(path.join(root, 'beta.json'), feed)
  if (!version.includes('-')) await writeFile(path.join(root, 'latest.json'), feed)
  await writeFile(path.join(root, 'SHA256SUMS'), sums.sort().join('\n') + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pubkey = (await readFile('src-tauri/updater.pub', 'utf8')).trim()
  const pkg = JSON.parse(await readFile('package.json', 'utf8'))
  await manifest(process.argv[2], process.env.RELEASE_TAG || `v${pkg.version}`, process.env.GITHUB_REPOSITORY, pubkey)
}
