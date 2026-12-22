// ECharts options for the Investments page: today's moves, live values, value over the day, recorded
// price history and each account's holdings. Money is cents; prices are dollars.

import { type Option, type Theme, esc } from './charts'
import { dateLabel } from './finance'
import { formatCompact, formatMoney } from './money'

const usd = (v: number) => v.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
const pct = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}%`

const base = (t: Theme) => ({ backgroundColor: 'transparent', textStyle: { fontFamily: t.font, color: t.text2 }, animation: t.motion, color: t.palette })
const tip = (t: Theme) => ({ confine: true, backgroundColor: t.dark ? '#2a2a30' : '#fff', borderColor: t.axis, textStyle: { color: t.text, fontSize: 12 } })
const grid = { left: 8, right: 16, top: 12, bottom: 8, containLabel: true }
const valueAxis = (t: Theme, formatter: (v: number) => string) => ({ type: 'value', scale: true, axisLabel: { color: t.text2, formatter }, splitLine: { lineStyle: { color: t.grid } } })
const axisText = (t: Theme) => ({ axisLine: { lineStyle: { color: t.axis } }, axisLabel: { color: t.text2, hideOverlap: true } })

/** Percent change today, one bar per ticker, best first. */
export function movesOption(moves: { ticker: string; pct: number }[], t: Theme): Option {
  const list = [...moves].sort((a, b) => b.pct - a.pct)
  return {
    ...base(t),
    grid,
    tooltip: { ...tip(t), trigger: 'item', formatter: (p: { name: string; value: number }) => `${esc(p.name)}: <b>${pct(p.value)}</b>` },
    xAxis: { type: 'category', data: list.map((m) => m.ticker), ...axisText(t) },
    // A bar's length is its size, so this axis starts at zero.
    yAxis: { ...valueAxis(t, (v) => `${v}%`), scale: false },
    series: [{ type: 'bar', barMaxWidth: 34, data: list.map((m) => ({ value: m.pct, itemStyle: { color: m.pct < 0 ? t.bad : t.good } })) }],
  }
}

/** Holdings sized by live value; green or red by today's move, stronger for bigger moves (full at 3%). */
export function mapOption(items: { name: string; value: number; pct: number }[], t: Theme): Option {
  return {
    ...base(t),
    tooltip: { ...tip(t), formatter: (p: { name: string; value: number; data: { pct?: number } }) => `${esc(p.name)}: <b>${esc(formatMoney(p.value))}</b>${p.data.pct === undefined ? '' : ` (${pct(p.data.pct)} today)`}` },
    series: [
      {
        type: 'treemap',
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        label: { color: '#fff', fontSize: 12, formatter: (p: { name: string; data: { pct: number } }) => `${p.name}\n${pct(p.data.pct)}` },
        itemStyle: { borderColor: t.bg, borderWidth: 1, gapWidth: 1 },
        data: items
          .filter((i) => i.value > 0)
          .map((i) => ({ ...i, itemStyle: { color: i.pct === 0 ? '#71717a' : i.pct > 0 ? '#15803d' : '#b91c1c', colorAlpha: i.pct === 0 ? 1 : 0.55 + 0.45 * Math.min(1, Math.abs(i.pct) / 3) } })),
      },
    ],
  }
}

/** The portfolio's value at each refresh today: [epoch ms, cents]. */
export function todayOption(points: [number, number][], t: Theme): Option {
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return {
    ...base(t),
    grid,
    tooltip: { ...tip(t), trigger: 'axis', formatter: (ps: { value: [number, number] }[]) => `${clock(ps[0].value[0])}: <b>${esc(formatMoney(ps[0].value[1]))}</b>` },
    // Half an hour of room either side: a lone point would otherwise get a whole day of axis.
    xAxis: { type: 'time', min: (points[0]?.[0] ?? 0) - 1_800_000, max: (points.at(-1)?.[0] ?? 0) + 1_800_000, ...axisText(t), axisLabel: { color: t.text2, hideOverlap: true, formatter: clock } },
    yAxis: valueAxis(t, (v) => formatCompact(v)),
    series: [{ type: 'line', showSymbol: points.length < 2, data: points, lineStyle: { width: 2 } }],
  }
}

/** One ticker's recorded prices, a point per trading day. */
export function historyOption(days: [string, number][], t: Theme): Option {
  return {
    ...base(t),
    grid,
    tooltip: { ...tip(t), trigger: 'axis', formatter: (ps: { name: string; value: number }[]) => `${esc(dateLabel(ps[0].name, true))}: <b>${esc(usd(ps[0].value))}</b>` },
    // Categories, not a time axis: weekends and days the app wasn't open leave no gap.
    xAxis: { type: 'category', data: days.map((d) => d[0]), ...axisText(t), axisLabel: { color: t.text2, hideOverlap: true, formatter: (d: string) => dateLabel(d) } },
    yAxis: valueAxis(t, usd),
    series: [{ type: 'line', showSymbol: days.length < 30, data: days.map((d) => d[1]), lineStyle: { width: 2 } }],
  }
}

/** Shares of a whole (allocation, one account's holdings): [name, cents], largest first. */
export function donutOption(entries: [string, number][], t: Theme): Option {
  return {
    ...base(t),
    tooltip: { ...tip(t), trigger: 'item', formatter: (p: { name: string; value: number; percent: number }) => `${esc(p.name)}: <b>${esc(formatMoney(p.value))}</b> (${p.percent}%)` },
    legend: { type: 'scroll', orient: 'vertical', right: 0, top: 'middle', textStyle: { color: t.text2, width: 130, overflow: 'truncate' } },
    series: [{ type: 'pie', radius: ['50%', '78%'], center: ['30%', '50%'], label: { show: false }, data: [...entries].filter((e) => e[1] > 0).sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name, value })) }],
  }
}

/** What an account holds: its positions by ticker (or name), plus cash outside them. */
export function accountSlices(balance: number, holdings: { ticker: string | null; name: string | null; value: number | null }[]): [string, number][] {
  const by = new Map<string, number>()
  for (const h of holdings) if (h.value) by.set(h.ticker ?? h.name ?? 'Unknown', (by.get(h.ticker ?? h.name ?? 'Unknown') ?? 0) + h.value)
  const cash = balance - holdings.reduce((s, h) => s + (h.value ?? 0), 0)
  if (cash > 100) by.set('Cash', (by.get('Cash') ?? 0) + cash)
  return [...by].sort((a, b) => b[1] - a[1])
}

/** Adds a refresh to the day's line, once per fetch time. */
export function addPoint(points: [number, number][], at: number, value: number): [number, number][] {
  return points.length && points[points.length - 1][0] >= at ? points : [...points, [at, value]]
}
