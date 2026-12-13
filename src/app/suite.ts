// The window's half of the Simple Suite link (docs/SIMPLE_SUITE_LINK.md): the backend passes on what a paired
// app asks for, and the window answers from the data it already has, so every figure agrees with the app. It
// also tells the backend when tables apps have read change, and shows pairing requests.

import { listen } from '@tauri-apps/api/event'
import { api, docListeners, errorMessage } from '../lib/ipc'
import { type SuiteCtx, describe, fingerprints, read } from '../lib/suite'
import { loadChartData } from './chart'
import { type Data, get, go, set, toast, useApp } from './store'

let cached: { data: Data; ctx: Promise<SuiteCtx> } | null = null
/** Tables apps have read since they were last all gone. */
const watched = new Set<string>()

export function context(data: Data): Promise<SuiteCtx> {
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

type Request = { rid: number; op: 'describe' | 'read' | 'validate' | 'native' | 'convert'; args: { dataset?: string; offset?: number; limit?: number; package?: string; dashboard?: string; tile?: string | null; filters?: unknown } }

void listen<Request>('suite:request', async ({ payload: { rid, op, args } }) => {
  try {
    const ctx = await context(await current())
    if (op === 'describe') return void (await api.suiteReply(rid, true, describe(ctx)))
    if (op === 'validate') {
      // A dashboard Simple Viz publishes: checked with the shared core (loaded only when one comes), then kept as
      // normalized here. It was built against this Simple Budget's tables, so a missing one is an error.
      const { checkPackage, missingMessage } = await import('../viz/package')
      const { pkg, problems, missing } = await checkPackage(String(args.package), describe(ctx).datasets)
      if (missing.length) throw new Error(missingMessage(missing))
      return void (await api.suiteReply(rid, true, { package: JSON.stringify(pkg), problems }))
    }
    if (op === 'native' || op === 'convert') {
      // Simple Viz adding one of these dashboards, or one of their charts, to a project it has open.
      const { convertNative, nativeList } = await import('../viz/convert')
      const docs = await api.getDocs<unknown>('dashboard')
      if (op === 'native') return void (await api.suiteReply(rid, true, nativeList(docs, ctx)))
      const doc = docs.find((d) => d.id === args.dashboard)
      if (!doc) throw new Error('Simple Budget has no such dashboard.')
      return void (await api.suiteReply(rid, true, convertNative(doc, args.tile ?? null, args.filters, ctx.calcs, (await api.appInfo()).version)))
    }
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

// The dashboard engine (src/viz) holds a copy of the tables a dashboard reads: it ends when Simple Budget locks. After
// unlocking it starts in the background when there are Viz dashboards, and when one is published, so the first one
// opens without the wait (several seconds: docs/PERFORMANCE.md).
void listen('viz:changed', () => void (get().data && import('../viz/engine').then((m) => m.warm())))

// A .simpleviz file the system opened the app with (double-click, Open With): once unlocked, shown in Dashboards'
// New dashboard, which checks it and adds it only when the person chooses Create.
const takeOpened = () =>
  get().data &&
  void api.vizOpened().then(
    (f) => f && (set({ opened: f }), go('dashboards')),
    (e) => toast(errorMessage(e), 'error'),
  )
void listen('simpleviz:open', takeOpened)

useApp.subscribe((s, prev) => {
  if (!prev.data && s.data) takeOpened()
  if (prev.data && !s.data) void import('../viz/engine').then((m) => m.close())
  else if (!prev.data && s.data)
    void api
      .vizList()
      .then((l) => (l.length ? import('../viz/engine').then((m) => m.warm()) : undefined))
      .catch(() => {})
})
