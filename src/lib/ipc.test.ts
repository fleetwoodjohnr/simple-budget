import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The backend allow-list (src-tauri/build.rs) and the frontend wrapper must name the same commands:
// a command missing from either side fails only at runtime.
describe('ipc', () => {
  it('wraps exactly the allow-listed commands', () => {
    const build = readFileSync(new URL('../../src-tauri/build.rs', import.meta.url), 'utf8')
    const list = /const COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/.exec(build)![1]
    const allowed = [...list.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()
    const ipc = readFileSync(new URL('./ipc.ts', import.meta.url), 'utf8')
    const called = [...ipc.matchAll(/call<[^(]*>\('(\w+)'/g)].map((m) => m[1]).sort()
    expect(called).toEqual(allowed)
  })
})
