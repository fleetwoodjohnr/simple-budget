// "Where your cash went": income into a total, out to spending categories and savings. Past
// transactions only, drawn by the same chart a dashboard would use.

import { useState } from 'react'
import { PRESETS, type Preset } from '../lib/query'
import { inputCls } from '../ui'
import { Card } from '../ui/page'
import { ChartView, useChartData } from './chart'

const PERIODS: Preset[] = ['this_month', 'last_month', 'last_3', 'last_6', 'last_12', 'this_year', 'last_year']

export function CashSankey({ className }: { className?: string }) {
  const data = useChartData()
  const [preset, setPreset] = useState<Preset>('last_3')
  return (
    <Card
      title="Where your cash went"
      className={className}
      actions={
        <div className="w-[160px]">
          <select aria-label="Cash flow period" className={inputCls} value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
            {PRESETS.filter((p) => PERIODS.includes(p.id)).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      }
    >
      <div className="h-[360px]">
        {data && (
          <ChartView
            data={data}
            title={false}
            spec={{ type: 'sankey', title: 'Where your cash went', query: { source: 'flows', dims: [{ field: 'from' }, { field: 'to' }], measures: [{ field: 'amount' }], filters: [], range: { preset }, compare: 'none' }, options: {} }}
          />
        )}
      </div>
      <p className="mt-1 text-[11.5px] text-text-3">From your recorded transactions; transfers between your own accounts are left out. “Saved” on the left means spending came out of savings.</p>
    </Card>
  )
}
