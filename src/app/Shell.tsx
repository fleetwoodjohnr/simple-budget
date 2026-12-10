import { Bell, Lock, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { go, mutate, navPrefs, set, setPref, useApp } from './store'
import { formatShortcut, runCommand, shortcutFor } from './commands'
import { PAGE_META } from './pages'
import { PROFILE_LABEL } from './Lock'
import { api } from '../lib/ipc'
import { CtxContent, CtxItem, CtxMenu, CtxTrigger, IconBtn, Pop, PopContent, PopTrigger, Tip, cx } from '../ui'
import { PAGE_VIEWS } from '../pages'
import { SyncButton } from './bank'
import { UpdatePill } from './updates'

/** The app icon (src-tauri/icons/icon.svg) redrawn small, without its shadow and sheen. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="sb-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#22d3ee" />
          <stop offset=".5" stopColor="#0e7490" />
          <stop offset="1" stopColor="#164e63" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="7" fill="url(#sb-logo)" />
      <rect x="7" y="7.25" width="18" height="17.5" rx="1.6" fill="#fff" />
      <g transform="rotate(-90 16 16)" fill="none" strokeWidth="2.6">
        <circle cx="16" cy="16" r="5.3" stroke="#0e7490" strokeDasharray="17.9 33.3" />
        <circle cx="16" cy="16" r="5.3" stroke="#22b8cf" strokeDasharray="7.9 33.3" strokeDashoffset="-18.3" />
        <circle cx="16" cy="16" r="5.3" stroke="#a5f3fc" strokeDasharray="6.2 33.3" strokeDashoffset="-26.6" />
      </g>
      <circle cx="16" cy="16" r="1.4" fill="#0e7490" />
    </svg>
  )
}

const NONE: never[] = []

function Notifications() {
  const list = useApp((s) => s.data?.notifications ?? NONE)
  const unread = list.filter((n) => !n.read).length
  return (
    <Pop>
      <Tip label="Notifications">
        <PopTrigger asChild>
          <button aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} className="relative inline-flex h-7 min-w-7 items-center justify-center rounded-md text-text-2 hover:bg-hover hover:text-text">
            <Bell className="size-4" />
            {unread > 0 && <span className="absolute right-0.5 top-0.5 size-2 rounded-full bg-accent ring-2 ring-bg" />}
          </button>
        </PopTrigger>
      </Tip>
      <PopContent align="end" className="w-[360px] p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <span className="text-[13px] font-semibold">Notifications</span>
          {unread > 0 && (
            <button className="text-[12px] text-accent-ink hover:underline" onClick={() => mutate(() => api.markRead(null))}>
              Mark all read
            </button>
          )}
        </div>
        <div className="max-h-[420px] overflow-y-auto">
          {list.length === 0 && <p className="p-4 text-center text-[12.5px] text-text-3">Nothing yet. Price increases, new subscriptions and missed bills show up here.</p>}
          {list.map((n) => (
            <div key={n.id} className={cx('border-b border-border px-3 py-2.5 last:border-0', !n.read && 'bg-accent-soft/40')}>
              <div className="flex items-start gap-2">
                {!n.read && <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />}
                <div className="min-w-0 flex-1">
                  <p className="text-[12.5px] font-medium">{n.title}</p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">{n.body}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </PopContent>
    </Pop>
  )
}

function TitleBar() {
  const { dark, profile } = useApp(useShallow((s) => ({ dark: s.dark, profile: s.profile })))
  return (
    <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border bg-bg px-2.5">
      <button onClick={() => go('overview')} className="mr-1 flex items-center gap-2 rounded-lg p-1 hover:opacity-85" aria-label="Overview">
        <Logo />
        <span className="text-[13px] font-semibold">Simple Budget</span>
      </button>
      {profile && (
        <Tip label={profile === 'demo' ? 'Made-up data for trying things out. Nothing here is real.' : profile === 'sandbox' ? 'Plaid Sandbox test data. Nothing here is real.' : 'Your real accounts'}>
          <span
            data-testid="profile-badge"
            className={cx(
              'rounded-full px-2 py-0.5 text-[11.5px] font-semibold',
              profile === 'production' ? 'bg-hover text-text-2' : 'bg-[color-mix(in_oklab,var(--warn)_18%,transparent)] text-[color-mix(in_oklab,var(--warn)_70%,var(--text))]'
            )}
          >
            {PROFILE_LABEL[profile]}
          </span>
        </Tip>
      )}
      <div className="flex-1" />
      <button onClick={() => runCommand('tools.palette')} className="mr-1 flex h-7 w-56 items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-panel px-2.5 text-[12px] text-text-3 hover:border-border-strong">
        <Search className="size-3.5" />
        <span className="flex-1 truncate text-left">Search</span>
        <span className="text-[11px]">{formatShortcut(shortcutFor('tools.palette'))}</span>
      </button>
      <UpdatePill />
      <SyncButton />
      <Notifications />
      <IconBtn label={dark ? 'Light mode' : 'Dark mode'} shortcut={shortcutFor('view.theme')} onClick={() => runCommand('view.theme')}>
        {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </IconBtn>
      <IconBtn label="Lock" shortcut={shortcutFor('app.lock')} onClick={() => runCommand('app.lock')}>
        <Lock className="size-4" />
      </IconBtn>
    </header>
  )
}

function Nav() {
  const { page } = useApp(useShallow((s) => ({ page: s.page, prefs: s.data?.prefs })))
  const nav = navPrefs()
  const items = nav.order.filter((p) => !nav.hidden.includes(p))
  const { collapsed } = nav
  return (
    <CtxMenu>
      <CtxTrigger asChild>
        <nav aria-label="Pages" className={cx('flex shrink-0 flex-col border-r border-border bg-bg py-2 transition-[width] duration-150', collapsed ? 'w-[52px] px-1.5' : 'w-[200px] px-2')}>
          <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
            {items.map((id) => {
              const m = PAGE_META[id]
              const active = page === id
              const sc = shortcutFor(`nav.${id}`)
              const btn = (
                <button
                  onClick={() => go(id)}
                  aria-current={active ? 'page' : undefined}
                  aria-label={collapsed ? m.label : undefined}
                  className={cx('flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors', active ? 'bg-accent-soft text-accent-ink' : 'text-text-2 hover:bg-hover hover:text-text')}
                >
                  <m.icon className="size-[17px] shrink-0" />
                  {!collapsed && <span className="flex-1 truncate text-left">{m.label}</span>}
                  {!collapsed && sc && <span className="text-[10.5px] font-normal text-text-3">{formatShortcut(sc)}</span>}
                </button>
              )
              return <li key={id}>{collapsed ? <Tip label={`${m.label} — ${m.hint}`} side="right">{btn}</Tip> : btn}</li>
            })}
          </ul>
          <Tip label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} shortcut={shortcutFor('view.navCollapse')} side="right">
            <button
              onClick={() => setPref('nav', { ...nav, collapsed: !collapsed })}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="mt-1 flex h-8 w-9 items-center justify-center rounded-lg text-text-2 hover:bg-hover hover:text-text"
            >
              {collapsed ? <PanelLeftOpen className="size-[17px]" /> : <PanelLeftClose className="size-[17px]" />}
            </button>
          </Tip>
        </nav>
      </CtxTrigger>
      <CtxContent>
        <CtxItem onSelect={() => set({ dialog: { kind: 'nav' } })}>Customize the sidebar…</CtxItem>
        <CtxItem onSelect={() => setPref('nav', { ...nav, collapsed: !collapsed })}>{collapsed ? 'Expand' : 'Collapse'} sidebar</CtxItem>
      </CtxContent>
    </CtxMenu>
  )
}

export function Shell() {
  const page = useApp((s) => s.page)
  const View = PAGE_VIEWS[page]
  const version = useApp((s) => s.data?.version)
  return (
    <div className="flex h-full flex-col" data-version={version}>
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Nav />
        <main className="min-w-0 flex-1 overflow-y-auto bg-workspace" key={page}>
          <View />
        </main>
      </div>
    </div>
  )
}
