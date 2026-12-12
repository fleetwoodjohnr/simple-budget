// Dashboard tiles on a 12-column grid. In edit mode a tile moves by dragging its header and resizes
// from its corner (pointer events, so it works the same in every webview), or with the keyboard:
// arrows move a focused tile, Shift+arrows resize it.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Copy, Download, GripVertical, Pencil, Trash2 } from 'lucide-react'
import { COLS, type Dashboard, type Tile, newTileId } from '../lib/dashboard'
import { IconBtn, Menu, MenuContent, MenuItem, MenuSep, MenuTrigger, cx } from '../ui'
import { type ChartData, ChartView, VisualView, showLiveHint } from './chart'

export const ROW = 64
const GAP = 12

const overlap = (a: Tile, b: Tile) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Places `moved` where it is and pushes anything it overlaps further down; then closes gaps upward. */
export function settle(tiles: Tile[], moved?: string): Tile[] {
  const fixed = tiles.filter((t) => t.id === moved)
  const rest = tiles.filter((t) => t.id !== moved).sort((a, b) => a.y - b.y || a.x - b.x)
  const placed: Tile[] = [...fixed]
  for (const t of rest) {
    const n = { ...t }
    while (placed.some((p) => overlap(p, n))) n.y++
    placed.push(n)
  }
  // Float everything up as far as it goes.
  const out: Tile[] = []
  for (const t of placed.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const n = { ...t }
    while (n.y > 0 && !out.some((p) => overlap(p, { ...n, y: n.y - 1 }))) n.y--
    out.push(n)
  }
  return out
}

/** A place for a new tile: below everything else. */
export const below = (tiles: Tile[]) => tiles.reduce((m, t) => Math.max(m, t.y + t.h), 0)

export function DashGrid({ d, data, edit, onChange, onEdit, onExport, publish }: {
  d: Dashboard
  data: ChartData
  edit: boolean
  onChange: (d: Dashboard) => void
  onEdit: (t: Tile) => void
  onExport?: (t: Tile, format: 'csv' | 'xlsx' | 'json') => void
  /** Charts published for Simple Viz (tile ids), and starting or stopping it. */
  /** Tiles still published to a .svisual file (retired: they can only be stopped). */
  publish?: { on: Set<string>; stop: (t: Tile) => void }
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [drag, setDrag] = useState<{ id: string; mode: 'move' | 'size'; x0: number; y0: number; t: Tile; now: Tile } | null>(null)
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(box.current!)
    return () => ro.disconnect()
  }, [])
  const colW = (width - GAP * (COLS - 1)) / COLS
  const live = useRef(drag)
  live.current = drag

  useEffect(() => {
    if (!drag) return
    const move = (e: PointerEvent) => {
      const dx = Math.round((e.clientX - drag.x0) / (colW + GAP))
      const dy = Math.round((e.clientY - drag.y0) / (ROW + GAP))
      const t = drag.t
      const now = drag.mode === 'move' ? { ...t, x: Math.max(0, Math.min(COLS - t.w, t.x + dx)), y: Math.max(0, t.y + dy) } : { ...t, w: Math.max(1, Math.min(COLS - t.x, t.w + dx)), h: Math.max(1, Math.min(40, t.h + dy)) }
      setDrag((x) => (x ? { ...x, now } : x))
    }
    const up = () => {
      const x = live.current
      if (x) onChange({ ...d, tiles: settle(d.tiles.map((t) => (t.id === x.id ? x.now : t)), x.id) })
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [drag?.id, drag?.mode, colW])

  const key = (t: Tile, e: React.KeyboardEvent) => {
    if (!edit || e.target !== e.currentTarget) return
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!dir) return
    e.preventDefault()
    const n = e.shiftKey ? { ...t, w: Math.max(1, Math.min(COLS - t.x, t.w + dir[0])), h: Math.max(1, t.h + dir[1]) } : { ...t, x: Math.max(0, Math.min(COLS - t.w, t.x + dir[0])), y: Math.max(0, t.y + dir[1]) }
    onChange({ ...d, tiles: settle(d.tiles.map((x) => (x.id === t.id ? n : x)), t.id) })
  }

  const rows = Math.max(below(d.tiles), drag ? drag.now.y + drag.now.h : 0)
  return (
    <div ref={box} className="relative" style={{ height: rows * (ROW + GAP) }}>
      {width > 0 &&
        d.tiles.map((t0) => {
          const t = drag?.id === t0.id ? drag.now : t0
          return (
            <section
              key={t.id}
              tabIndex={edit ? 0 : undefined}
              onKeyDown={(e) => key(t0, e)}
              aria-label={t.chart?.title || t.visual?.title || (t.text ? 'Note' : 'Chart')}
              className={cx('group absolute flex flex-col rounded-xl border bg-panel p-3', edit ? 'border-dashed border-border-strong focus:outline-2 focus:outline-accent' : 'border-border', drag?.id === t.id && 'z-10 shadow-lg')}
              style={{ left: t.x * (colW + GAP), top: t.y * (ROW + GAP), width: t.w * colW + (t.w - 1) * GAP, height: t.h * ROW + (t.h - 1) * GAP, transition: drag?.id === t.id ? 'none' : 'left 120ms, top 120ms' }}
            >
              {edit && (
                <div className="-mx-1 -mt-1 mb-1 flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Drag to move"
                    className="flex min-w-0 flex-1 cursor-grab items-center gap-1 rounded px-1 py-0.5 text-[11.5px] text-text-3 hover:bg-hover active:cursor-grabbing"
                    onPointerDown={(e) => {
                      e.preventDefault()
                      setDrag({ id: t.id, mode: 'move', x0: e.clientX, y0: e.clientY, t: t0, now: t0 })
                    }}
                  >
                    <GripVertical className="size-3.5 shrink-0" />
                    <span className="truncate">{t.chart?.title || t.visual?.title || (t.text !== undefined ? 'Note' : '')}</span>
                  </button>
                  {!t.visual && (
                    <IconBtn label="Edit" size="sm" onClick={() => onEdit(t0)}>
                      <Pencil className="size-3.5" />
                    </IconBtn>
                  )}
                  <IconBtn label="Duplicate" size="sm" onClick={() => onChange({ ...d, tiles: settle([...d.tiles, { ...t0, id: newTileId(), y: t0.y + t0.h }]) })}>
                    <Copy className="size-3.5" />
                  </IconBtn>
                  <IconBtn label="Remove" size="sm" onClick={() => onChange({ ...d, tiles: settle(d.tiles.filter((x) => x.id !== t0.id)) })}>
                    <Trash2 className="size-3.5" />
                  </IconBtn>
                </div>
              )}
              {!edit && t.chart && onExport && (
                <div className="absolute right-1.5 top-1.5 z-[1] opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                  <Menu>
                    <MenuTrigger asChild>
                      <IconBtn label={`Export data: ${t.chart.title || 'chart'}`} size="sm">
                        <Download className="size-3.5" />
                      </IconBtn>
                    </MenuTrigger>
                    <MenuContent align="end">
                      <MenuItem onSelect={() => onExport(t0, 'csv')}>Data as CSV</MenuItem>
                      <MenuItem onSelect={() => onExport(t0, 'xlsx')}>Data as Excel</MenuItem>
                      <MenuItem onSelect={() => onExport(t0, 'json')}>Data as JSON</MenuItem>
                      {publish?.on.has(t0.id) && (
                        <>
                          <MenuSep />
                          <MenuItem onSelect={() => publish.stop(t0)}>Stop publishing for Simple Viz</MenuItem>
                          <MenuItem onSelect={showLiveHint}>Replace with a live dashboard…</MenuItem>
                        </>
                      )}
                    </MenuContent>
                  </Menu>
                </div>
              )}
              <div className="min-h-0 flex-1">
                {t.chart ? (
                  <ChartView spec={t.chart} data={data} dash={d} title={!edit} />
                ) : t.visual ? (
                  <VisualView id={t.visual.id} title={!edit} version={data.version} />
                ) : (
                  <p className="h-full overflow-auto whitespace-pre-wrap text-[13px] leading-relaxed text-text-2">{t.text}</p>
                )}
              </div>
              {edit && (
                <div
                  aria-hidden
                  className="absolute bottom-0.5 right-0.5 size-3.5 cursor-nwse-resize rounded-sm border-b-2 border-r-2 border-text-3"
                  onPointerDown={(e) => {
                    e.preventDefault()
                    setDrag({ id: t.id, mode: 'size', x0: e.clientX, y0: e.clientY, t: t0, now: t0 })
                  }}
                />
              )}
            </section>
          )
        })}
    </div>
  )
}
