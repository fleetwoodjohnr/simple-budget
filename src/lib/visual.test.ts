import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Result } from './query'
import { type Visual, fromVisual, toVisual } from './visual'

const dir = join(__dirname, '../../tests/fixtures/svisual')
const fixture = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Visual

const spending: Result = {
  cols: [
    { id: 'date', label: 'Month', type: 'date', kind: 'dim', grain: 'month' },
    { id: 'category', label: 'Category', type: 'text', kind: 'dim' },
    { id: 'spending', label: 'Spending', type: 'money', kind: 'measure' },
    { id: 'share', label: 'Share', type: 'percent', kind: 'measure' },
  ],
  rows: [
    ['2026-10-01', 'Groceries', 41235, 0.42],
    ['2026-10-01', 'Dining out', 18750, 0.19],
    ['2026-11-01', 'Groceries', 39810, 0.4],
    ['2026-11-01', null, null, null],
  ],
  truncated: false,
  range: null,
  compareRange: null,
  errors: [],
}

describe('Simple Visual files', () => {
  it('writes what the shared sample of a Simple Budget file shows', () => {
    const { updatedAt, ...v } = toVisual({ type: 'stacked', title: 'Spending by month' }, spending, '0.2.0')
    const { updatedAt: _, ...want } = fixture('ok-budget.svisual')
    expect(v).toEqual(want)
    expect(Date.parse(updatedAt!)).not.toBeNaN()
  })
  it('reads its own files back exactly', () => {
    const back = fromVisual(toVisual({ type: 'stacked', title: 'T' }, spending, '0.2.0'))
    expect(back.type).toBe('stacked')
    expect(back.result.rows).toEqual(spending.rows)
    expect(back.result.cols.map((c) => [c.label, c.type, c.kind, c.grain])).toEqual(spending.cols.map((c) => [c.label, c.type, c.kind, c.grain]))
  })
  it('reads a Simple Viz file: dimensions first, booleans and times as text, plain numbers', () => {
    const v = fromVisual(fixture('ok-viz.svisual'))
    expect(v.type).toBe('bar')
    expect(v.result.cols.map((c) => [c.label, c.type, c.kind])).toEqual([
      ['Region', 'text', 'dim'],
      ['Open', 'text', 'dim'],
      ['Last order', 'text', 'dim'],
      ['Sales', 'number', 'measure'],
      ['Orders', 'number', 'measure'],
    ])
    expect(v.result.rows[0]).toEqual(['East', 'Yes', '2026-12-01T09:30:00Z', 125000.5, 310])
  })
  it('reads what Simple Viz publishes (its writer makes this sample in its own tests)', () => {
    const v = fromVisual(fixture('ok-viz-published.svisual'))
    expect([v.type, v.title]).toEqual(['stacked', 'Revenue by month'])
    expect(v.result.cols.map((c) => [c.label, c.type, c.kind, c.grain])).toEqual([
      ['Month', 'date', 'dim', 'month'],
      ['Region', 'text', 'dim', undefined],
      ['Placed', 'text', 'dim', undefined],
      ['Placed (local)', 'text', 'dim', undefined],
      ['Open', 'text', 'dim', undefined],
      ['Sum of Revenue', 'money', 'measure', undefined],
      ['Share', 'percent', 'measure', undefined],
      ['Orders', 'number', 'measure', undefined],
    ])
    expect(v.result.rows).toEqual([
      ['2026-10-01', 'East', '2026-10-03T09:30:00.123456Z', '2026-10-03T09:30:00+05:00', 'Yes', 125050, 0.25, 12],
      ['2026-11-01', 'West', '2026-11-04T17:05:09Z', '2026-11-04T17:05:09.5-03:30', 'No', 98000, 0.125, 7],
      ['2026-11-01', null, null, null, null, null, null, 0],
    ])
  })
  it('gives repeated column names a number', () => {
    const r: Result = { ...spending, cols: spending.cols.map((c) => ({ ...c, label: c.kind === 'measure' ? 'Amount' : c.label })) }
    expect(toVisual({ type: 'table', title: '' }, r, '0.2.0').columns.map((c) => c.name)).toEqual(['Month', 'Category', 'Amount', 'Amount (2)'])
  })
  it('keeps markup as text and draws an unknown chart as a table', () => {
    const v = fromVisual(fixture('ok-html-text.svisual'))
    expect(v.type).toBe('table')
    expect(v.title).toBe('<img src=x onerror=alert(1)>')
    expect(v.result.rows[0][0]).toBe('<b onmouseover=alert(1)>x</b>')
  })
  it('has every sample file', () => expect(readdirSync(dir).filter((f) => f.endsWith('.svisual')).length).toBeGreaterThanOrEqual(10))
})
