// Dashboard pictures: paints what's on screen onto a canvas (chart canvases copied as they are,
// backgrounds and text redrawn from the page's own layout), then saves it as PNG or as a PDF of
// JPEG pages. No library: the PDF writer below is the minimum the format needs.

import type { ExportTable } from './types'
import type { Col, Result } from './query'

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
const visible = (c: string) => c !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(c)
type Box = { x: number; y: number; w: number; h: number }

function roundRect(g: CanvasRenderingContext2D, b: Box, r: number) {
  g.beginPath()
  g.roundRect(b.x, b.y, b.w, b.h, Math.min(r, b.w / 2, b.h / 2))
}

/**
 * Paints `root` (the dashboard grid; each tile a <section>) below a title.
 * Returns the canvas and where tiles start, so pages can break between them.
 */
export async function paint(root: HTMLElement, title: string, subtitle: string, scale = 2): Promise<{ canvas: HTMLCanvasElement; breaks: number[] }> {
  await document.fonts.ready
  const r0 = root.getBoundingClientRect()
  const pad = 24
  const head = 64
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil((r0.width + pad * 2) * scale)
  canvas.height = Math.ceil((r0.height + head + pad) * scale)
  const g = canvas.getContext('2d')!
  g.scale(scale, scale)
  // JPEG has no transparency: always paint the background first.
  g.fillStyle = css('--bg', '#f7f7f8')
  g.fillRect(0, 0, canvas.width, canvas.height)
  const font = getComputedStyle(document.body).fontFamily
  g.fillStyle = css('--text', '#17171c')
  g.font = `600 20px ${font}`
  g.textBaseline = 'alphabetic'
  g.fillText(title, pad, 34)
  g.fillStyle = css('--text-2', '#55555f')
  g.font = `400 12.5px ${font}`
  g.fillText(subtitle, pad, 54)

  const at = (r: DOMRect): Box => ({ x: r.left - r0.left + pad, y: r.top - r0.top + head, w: r.width, h: r.height })
  const sections = [...root.querySelectorAll('section')]
  const breaks = [...new Set(sections.map((s) => Math.round((at(s.getBoundingClientRect()).y - 6) * scale)))].sort((a, b) => a - b)

  for (const s of sections) {
    const sb = at(s.getBoundingClientRect())
    const st = getComputedStyle(s)
    roundRect(g, sb, parseFloat(st.borderTopLeftRadius) || 0)
    g.fillStyle = st.backgroundColor
    g.fill()
    g.strokeStyle = st.borderTopColor
    g.lineWidth = 1
    g.stroke()
    g.save()
    roundRect(g, sb, parseFloat(st.borderTopLeftRadius) || 0)
    g.clip()
    // Backgrounds inside the tile (progress bars, table headers), in page order.
    for (const el of s.querySelectorAll<HTMLElement>('*')) {
      const es = getComputedStyle(el)
      if (!visible(es.backgroundColor) || el.tagName === 'CANVAS') continue
      const b = at(el.getBoundingClientRect())
      if (!b.w || !b.h) continue
      roundRect(g, b, parseFloat(es.borderTopLeftRadius) || 0)
      g.fillStyle = es.backgroundColor
      g.fill()
    }
    // Charts: copy their canvases.
    for (const c of s.querySelectorAll('canvas')) {
      const b = at(c.getBoundingClientRect())
      if (b.w && b.h) g.drawImage(c, b.x, b.y, b.w, b.h)
    }
    // Text, clipped to whatever scroll box holds it.
    const walk = document.createTreeWalker(s, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const text = n.textContent ?? ''
      const el = n.parentElement
      if (!el || !text.trim() || el.closest('[aria-hidden="true"]')) continue
      const es = getComputedStyle(el)
      if (es.visibility === 'hidden' || es.display === 'none') continue
      const clip = el.closest<HTMLElement>('.overflow-auto, .overflow-y-auto, .truncate') ?? s
      const cb = at(clip.getBoundingClientRect())
      g.save()
      g.beginPath()
      g.rect(cb.x, cb.y, cb.w, cb.h)
      g.clip()
      g.font = `${es.fontWeight} ${es.fontSize} ${es.fontFamily}`
      g.fillStyle = es.color
      g.textBaseline = 'middle'
      range.selectNodeContents(n)
      const rects = range.getClientRects()
      if (rects.length <= 1) {
        const b = at(range.getBoundingClientRect())
        if (b.w) g.fillText(text.replace(/\s+/g, ' '), b.x, b.y + b.h / 2)
      } else {
        // Wrapped text: place each word where the page put it.
        const re = /\S+/g
        for (let m = re.exec(text); m; m = re.exec(text)) {
          range.setStart(n, m.index)
          range.setEnd(n, m.index + m[0].length)
          const b = at(range.getBoundingClientRect())
          if (b.w) g.fillText(m[0], b.x, b.y + b.h / 2)
        }
      }
      g.restore()
    }
    g.restore()
  }
  return { canvas, breaks }
}

export const pngBytes = (c: HTMLCanvasElement) => blobBytes(c, 'image/png')
async function blobBytes(c: HTMLCanvasElement, type: string, quality?: number): Promise<Uint8Array> {
  const b = await new Promise<Blob | null>((ok) => c.toBlob(ok, type, quality))
  if (!b) throw new Error('The picture could not be made.')
  return new Uint8Array(await b.arrayBuffer())
}

/** Cuts the canvas into page-shaped pieces, breaking between tiles where it can. */
export function slices(height: number, pageH: number, breaks: number[]): [number, number][] {
  const out: [number, number][] = []
  for (let y = 0; y < height; ) {
    if (y + pageH >= height) {
      out.push([y, height])
      break
    }
    const fit = breaks.filter((b) => b > y + pageH * 0.3 && b <= y + pageH)
    const next = fit.length ? fit[fit.length - 1] : y + pageH
    out.push([y, next])
    y = next
  }
  return out
}

/** A PDF of the canvas on landscape pages (A4 or US Letter), one JPEG per page. */
export async function pdfBytes(canvas: HTMLCanvasElement, breaks: number[], paper: 'a4' | 'letter' = 'a4'): Promise<Uint8Array> {
  const [pw, ph] = paper === 'a4' ? [842, 595] : [792, 612]
  const m = 24
  const k = (pw - 2 * m) / canvas.width
  const pages = []
  for (const [y0, y1] of slices(canvas.height, Math.floor((ph - 2 * m) / k), breaks)) {
    const c = document.createElement('canvas')
    c.width = canvas.width
    c.height = y1 - y0
    const g = c.getContext('2d')!
    g.drawImage(canvas, 0, y0, c.width, c.height, 0, 0, c.width, c.height)
    pages.push({ jpeg: await blobBytes(c, 'image/jpeg', 0.92), w: c.width, h: c.height })
  }
  return pdf(pages, pw, ph, m, k)
}

/** The PDF itself: a catalog, a page tree, and per page a content stream drawing one JPEG. */
export function pdf(pages: { jpeg: Uint8Array; w: number; h: number }[], pw: number, ph: number, margin: number, k: number): Uint8Array {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let size = 0
  const put = (x: string | Uint8Array) => {
    const b = typeof x === 'string' ? enc.encode(x) : x
    parts.push(b)
    size += b.length
  }
  const obj = (n: number, body: string) => {
    offsets[n] = size
    put(`${n} 0 obj\n${body}\nendobj\n`)
  }
  put('%PDF-1.4\n')
  put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])) // marks the file as binary
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`)
  pages.forEach((p, i) => {
    const n = 3 + i * 3
    const w = (p.w * k).toFixed(2)
    const h = (p.h * k).toFixed(2)
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`)
    const draw = `q ${w} 0 0 ${h} ${margin} ${(ph - margin - p.h * k).toFixed(2)} cm /Im0 Do Q`
    obj(n + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`)
    offsets[n + 2] = size
    put(`${n + 2} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`)
    put(p.jpeg)
    put('\nendstream\nendobj\n')
  })
  const count = 3 + pages.length * 3
  const xref = size
  put(`xref\n0 ${count}\n0000000000 65535 f \n`)
  for (let n = 1; n < count; n++) put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`)
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  const out = new Uint8Array(size)
  let o = 0
  for (const b of parts) (out.set(b, o), (o += b.length))
  return out
}

/** A query result as an export table: money stays in cents, dates stay ISO. */
export function toTable(r: Result): ExportTable {
  const type = (c: Col): ExportTable['columns'][number]['type'] => (c.type === 'money' || c.type === 'percent' || c.type === 'number' || c.type === 'date' ? c.type : 'text')
  return { columns: r.cols.map((c) => ({ label: c.label, type: type(c) })), rows: r.rows.map((row) => row.map((v) => (typeof v === 'number' && !Number.isFinite(v) ? null : v))) }
}

/** A file name from a title: letters, digits and dashes. */
export const fileName = (title: string, ext: string) => `${title.trim().replace(/[^\w ()-]+/g, '-').replace(/\s+/g, ' ').slice(0, 80) || 'export'}.${ext}`
