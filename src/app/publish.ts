// Charts published for Simple Viz (.svisual files): written again a moment after the data or a dashboard
// changes, so Simple Viz shows the same numbers as Simple Budget.

import { parseDashboard } from '../lib/dashboard'
import { api, errorMessage } from '../lib/ipc'
import { toVisual } from '../lib/visual'
import { loadChartData, runChart } from './chart'
import { toast, useApp } from './store'

let timer: number | undefined
const failing = new Set<string>()

export async function publishAll() {
  const s = useApp.getState()
  if (!s.data || !s.info) return
  const outs = await api.visualOutputs().catch(() => [])
  if (!outs.length) return
  const [docs, data] = await Promise.all([api.getDocs<unknown>('dashboard'), loadChartData(s.data)])
  for (const o of outs) {
    const cut = o.key.lastIndexOf('/')
    const doc = docs.find((x) => x.id === o.key.slice(0, cut))
    const d = doc && parseDashboard(doc.body)
    const t = d?.tiles.find((x) => x.id === o.key.slice(cut + 1))
    if (!d || !t?.chart) continue
    try {
      await api.visualWrite(o.key, toVisual(t.chart, runChart(t.chart, data, d), s.info.version))
      failing.delete(o.key)
    } catch (e) {
      // Once per file until it works again, not on every change.
      if (!failing.has(o.key)) toast(`Couldn’t update ${o.fileName} for Simple Viz. ${errorMessage(e)}`, 'error')
      failing.add(o.key)
    }
  }
}

/** Publishes in a moment (changes come in bursts). */
export function publishSoon() {
  clearTimeout(timer)
  timer = window.setTimeout(() => void publishAll(), 2000)
}

useApp.subscribe((s, prev) => {
  if (s.data && s.data.version !== prev.data?.version) publishSoon()
})
