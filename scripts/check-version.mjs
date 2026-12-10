// Fails unless the tag matches package.json, tauri.conf.json and Cargo.toml.
import { readFileSync } from 'node:fs'
const pkg = JSON.parse(readFileSync('package.json', 'utf8')).version
const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).version
const cargo = readFileSync('Cargo.toml', 'utf8').match(/^version = "([^"]+)"/m)?.[1]
const tag = process.env.RELEASE_TAG || `v${pkg}`
if (!/^v\d+\.\d+\.\d+(-beta\.\d+)?$/.test(tag)) throw new Error(`${tag} isn't vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-beta.N`)
if ([pkg, conf, cargo].some((v) => `v${v}` !== tag)) throw new Error(`${tag} doesn't match package.json ${pkg}, tauri.conf.json ${conf}, Cargo.toml ${cargo}`)
console.log(`Versions match ${tag}`)
