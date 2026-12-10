// Build scaffolding: pages that later build phases replace. Deleted once every page exists.
import { useApp } from '../app/store'
import { PAGE_META } from '../app/pages'
import { Card, Empty, Page } from '../ui/page'

export function Pending() {
  const page = useApp((s) => s.page)
  const m = PAGE_META[page]
  return (
    <Page title={m.label} subtitle={m.hint}>
      <Card>
        <Empty icon={<m.icon />} title="Not built yet" />
      </Card>
    </Page>
  )
}
