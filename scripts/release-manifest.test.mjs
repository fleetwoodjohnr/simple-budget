// node --test scripts/   (a throwaway Ed25519 key in minisign format, made for the test)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, randomBytes, createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { verifyArtifact, manifest } from './release-manifest.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const id = randomBytes(8)
const pub = Buffer.from(`untrusted comment: test\n${Buffer.concat([Buffer.from('Ed'), id, publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)]).toString('base64')}\n`).toString('base64')
function signature(bytes, version = '0.2.0') {
  const packet = Buffer.concat([Buffer.from('ED'), id, sign(null, createHash('blake2b512').update(bytes).digest(), privateKey)])
  const comment = `timestamp:1\tfile:x\tversion:${version}`
  const global = sign(null, Buffer.concat([packet.subarray(10), Buffer.from(comment)]), privateKey)
  return Buffer.from(`untrusted comment: test\n${packet.toString('base64')}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`).toString('base64')
}

test('signatures: bytes, trusted comment and version all checked', () => {
  const bytes = Buffer.from('signed update')
  verifyArtifact(bytes, signature(bytes), pub, '0.2.0')
  assert.throws(() => verifyArtifact(bytes, signature(bytes), pub, '0.2.1'), /version/)
  assert.throws(() => verifyArtifact(Buffer.from('changed'), signature(bytes), pub, '0.2.0'))
  assert.throws(() => verifyArtifact(bytes, signature(bytes), 'not a key', '0.2.0'))
  const edited = Buffer.from(Buffer.from(signature(bytes), 'base64').toString().replace('timestamp:1', 'timestamp:2')).toString('base64')
  assert.throws(() => verifyArtifact(bytes, edited, pub, '0.2.0'), /Trusted comment/)
})

async function release(root, version) {
  const builds = {
    'linux-x86_64': ['Simple Budget_x_amd64.AppImage', 'Simple Budget_x_amd64.deb', 'Simple Budget-x.x86_64.rpm'],
    'linux-aarch64': ['Simple Budget_x_aarch64.AppImage', 'Simple Budget_x_arm64.deb', 'Simple Budget-x.aarch64.rpm'],
    'windows-x86_64': ['Simple Budget_x_x64-setup.exe', 'Simple Budget_x_x64_en-US.msi', 'Simple Budget_x_x64_portable.zip'],
    'windows-aarch64': ['Simple Budget_x_arm64-setup.exe'],
    'darwin-universal': ['Simple Budget.app.tar.gz', 'Simple Budget_x_universal.dmg'],
  }
  for (const [build, names] of Object.entries(builds)) {
    await mkdir(path.join(root, build), { recursive: true })
    for (const name of names.filter((n) => !(version.includes('-') && n.endsWith('.msi')))) {
      const file = path.join(root, build, name)
      await writeFile(file, file)
      await writeFile(`${file}.sig`, signature(Buffer.from(file), version))
    }
  }
}

test('feeds cover every platform; beta tags only update the beta feed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sb-release-'))
  try {
    await assert.rejects(manifest(root, 'v0.2.0', 'owner/repo', pub), /Incomplete/)
    await release(root, '0.2.0')
    await assert.rejects(manifest(root, 'v0.2.1', 'owner/repo', pub), /version/, 'signed for another version')
    await manifest(root, 'v0.2.0', 'owner/repo', pub)
    const feed = JSON.parse(await readFile(path.join(root, 'latest.json'), 'utf8'))
    assert.deepEqual(feed, JSON.parse(await readFile(path.join(root, 'beta.json'), 'utf8')))
    assert.deepEqual(Object.keys(feed.platforms).sort(), ['darwin-aarch64-app', 'darwin-x86_64-app', 'linux-aarch64', 'linux-aarch64-appimage', 'linux-aarch64-deb', 'linux-aarch64-rpm', 'linux-x86_64', 'linux-x86_64-appimage', 'linux-x86_64-deb', 'linux-x86_64-rpm', 'windows-aarch64-nsis', 'windows-x86_64-msi', 'windows-x86_64-nsis'])
    assert.equal(feed.platforms['darwin-x86_64-app'].url, feed.platforms['darwin-aarch64-app'].url, 'one universal app')
    assert.match(feed.platforms['windows-aarch64-nsis'].url, /^https:\/\/github\.com\/owner\/repo\/releases\/download\/v0\.2\.0\/windows-aarch64-Simple\.Budget_x_arm64-setup\.exe$/)
    const sums = await readFile(path.join(root, 'SHA256SUMS'), 'utf8')
    assert.equal(sums.trim().split('\n').length, 12)
    assert.match(feed.platforms['linux-x86_64-rpm'].url, /\/linux-x86_64-Simple\.Budget-x\.x86_64\.rpm$/)
    await access(path.join(root, 'linux-x86_64', 'linux-x86_64-Simple.Budget-x.x86_64.rpm.sig'))
    assert.match(sums, /  darwin-universal-Simple\.Budget_x_universal\.dmg\n/)
    await access(path.join(root, 'linux-x86_64', 'linux-x86_64-Simple.Budget_x_amd64.AppImage.sig'))
    await assert.rejects(manifest(root, 'untrusted tag', 'owner/repo', pub))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
  const beta = await mkdtemp(path.join(os.tmpdir(), 'sb-release-'))
  try {
    await release(beta, '0.3.0-beta.1')
    await manifest(beta, 'v0.3.0-beta.1', 'owner/repo', pub)
    const betaFeed = JSON.parse(await readFile(path.join(beta, 'beta.json'), 'utf8'))
    assert.equal(betaFeed.platforms['windows-x86_64-msi'], undefined, 'betas ship no MSI')
    await assert.rejects(access(path.join(beta, 'latest.json')), 'a beta never reaches the stable feed')
  } finally {
    await rm(beta, { recursive: true, force: true })
  }
})
