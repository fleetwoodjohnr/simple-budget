// The window's half of the Simple Suite link (docs/SIMPLE_SUITE_LINK.md): the backend passes on what a paired
// app asks for, and the window answers from the data it already has, so every figure agrees with the app. It
// also tells the backend when tables apps have read change, and shows pairing requests.

import { listen } from '@tauri-apps/api/event'
import { api, docListeners, errorMessage } from '../lib/ipc'
import { type SuiteCtx, describe, fingerprints, read } from '../lib/suite'
import { loadChartData } from './chart'
import { type Data, get, set, useApp } from './store'

let cached: { data: Data; ctx: Promise<SuiteCtx> } | null = null
/** Tables apps have read since they were last all gone. */
const watched = new Set<string>()

function context(data: Data): Promise<SuiteCtx> {
  if (cached?.data !== data) {
    const ctx = loadChartData(data).then((c) => ({ ...c.ctx, rawFacts: data.rawFacts, pending: data.pending, calcs: c.calcs }))
    cached = { data, ctx }
  }
  return cached.ctx
}

/** The open profile's data, waiting briefly while it loads (just after unlocking). */
async function current(): Promise<Data> {
  for (let i = 0; i < 100; i++) {
    const d = get().data
    if (d) return d
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('Simple Budget is still opening your data. Try again in a moment.')
}

type Request = { rid: number; op: 'describe' | 'read'; args: { dataset?: string; offset?: number; limit?: number } }

void listen<Request>('suite:request', async ({ payload: { rid, op, args } }) => {
  try {
    const ctx = await context(await current())
    if (op === 'describe') return void (await api.suiteReply(rid, true, describe(ctx)))
    const name = String(args.dataset)
    const t = read(ctx, name, Number(args.offset) || 0, Number(args.limit) || 0)
    watched.add(name)
    await api.suiteReply(rid, true, t)
  } catch (e) {
    await api.suiteReply(rid, false, errorMessage(e)).catch(() => {})
  }
})

void listen<{ rid: number; client: string; exe: string | null; scopes: string[] }>('suite:pair', ({ payload }) => set({ dialog: { kind: 'suite-pair', ...payload } }))
void listen<number>('suite:pair-done', ({ payload }) => {
  const d = get().dialog
  if (d?.kind === 'suite-pair' && d.rid === payload) set({ dialog: null })
})

/** Tells apps which of the tables they read changed. */
function announce(data: Data | null) {
  if (!data || !watched.size) return
  void context(data)
    .then((ctx) => (get().data === data ? api.suiteChanged(fingerprints(ctx, watched)) : null))
    .then((live) => live === 0 && watched.clear())
    .catch(() => {})
}

// After each reload (a sync, an import, an edit, a preference), and each saved budget, goal or field.
useApp.subscribe((s, prev) => s.data !== prev.data && announce(s.data))
docListeners.add(() => {
  cached = null
  announce(get().data)
})
