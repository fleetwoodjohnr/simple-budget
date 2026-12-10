import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pdf, slices } from './snapshot'

// The smallest valid JPEG (1×1 pixel), so the PDF can be opened by a real reader.
const JPEG = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='), (c) => c.charCodeAt(0))

describe('snapshot', () => {
  it('writes a PDF whose cross-reference table points at each object', () => {
    const bytes = pdf([{ jpeg: JPEG, w: 1, h: 1 }, { jpeg: JPEG, w: 1, h: 1 }], 842, 595, 24, 794)
    const text = new TextDecoder('latin1').decode(bytes)
    expect(text.startsWith('%PDF-1.4\n')).toBe(true)
    const xref = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(xref, xref + 4)).toBe('xref')
    const entries = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]))
    expect(entries.length).toBe(2 + 2 * 3)
    entries.forEach((off, i) => expect(text.slice(off).startsWith(`${i + 1} 0 obj`)).toBe(true))
    // Stream lengths are byte counts.
    for (const m of text.matchAll(/\/Length (\d+) >>\nstream\n/g)) expect(text.slice(m.index! + m[0].length + Number(m[1]), m.index! + m[0].length + Number(m[1]) + 10)).toBe('\nendstream')
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, bytes)
  })
  it('breaks pages between tiles when one fits', () => {
    expect(slices(1000, 400, [0, 150, 380, 600, 900])).toEqual([[0, 380], [380, 600], [600, 1000]])
    expect(slices(1000, 400, [])).toEqual([[0, 400], [400, 800], [800, 1000]])
    expect(slices(300, 400, [100])).toEqual([[0, 300]])
  })
})
