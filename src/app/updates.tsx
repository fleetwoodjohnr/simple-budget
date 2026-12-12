import { useEffect } from 'react'
import { create } from 'zustand'
import { Download } from 'lucide-react'
import { go, lock, refreshInfo, toast, useApp } from './store'
import { api, errorMessage } from '../lib/ipc'
import type { AppConfig, UpdateInfo } from '../lib/types'
import { dateLabel } from '../lib/finance'
import { Btn, Segmented, inputCls } from '../ui'
import { Card } from '../ui/page'

type Phase = 'idle' | 'checking' | 'none' | 'installing'
const useUpdate = create<{ found: UpdateInfo | null; phase: Phase; error: string | null }>(() => ({ found: null, phase: 'idle', error: null }))

async function check() {
  if (['checking', 'installing'].includes(useUpdate.getState().phase)) return null
  useUpdate.setState({ phase: 'checking', error: null })
  try {
    const found = await api.updateCheck()
    useUpdate.setState({ found, phase: found ? 'idle' : 'none' })
    return found
  } catch (e) {
    useUpdate.setState({ phase: 'idle', error: errorMessage(e) })
    return null
  } finally {
    await refreshInfo().catch(() => {})
  }
}

export async function install() {
  useUpdate.setState({ phase: 'installing', error: null })
  try {
    await api.updateInstall() // restarts the app when it works
  } catch (e) {
    useUpdate.setState({ phase: 'idle', error: errorMessage(e) })
    // If it failed after the database was closed, clear the window and show the lock screen.
    await refreshInfo().catch(() => {})
    if (!useApp.getState().info?.open) {
      toast(errorMessage(e), 'error')
      await lock()
    }
  }
}

async function saveConfig(c: Partial<AppConfig>) {
  const cfg = useApp.getState().info!.config
  await api.setConfig({ ...cfg, ...c }).catch((e) => toast(errorMessage(e), 'error'))
  await refreshInfo()
}

/** Checks in the background when a check is due (by default once a day). */
export function useUpdateCheck() {
  const cfg = useApp((s) => s.info?.config)
  const configured = useApp((s) => s.info?.updates.configured)
  const days = cfg?.updateCheckDays ?? 0
  useEffect(() => {
    if (!configured || !days) return
    const due = () => {
      const last = useApp.getState().info?.config.updateLastCheck
      if (!last || Date.now() - Date.parse(last) >= days * 86_400_000) void check()
    }
    due()
    const t = setInterval(due, 60 * 60 * 1000)
    return () => clearInterval(t)
  }, [configured, days])
}

/** A title bar button while a new version waits (unless the user said "not now" to it). */
export function UpdatePill() {
  const found = useUpdate((s) => s.found)
  const postponed = useApp((s) => s.info?.config.updatePostponed)
  if (!found || found.version === postponed) return null
  return (
    <button onClick={() => go('settings')} className="mr-1 flex h-7 items-center gap-1.5 rounded-lg bg-accent-soft px-2.5 text-[12px] font-medium text-accent-ink hover:opacity-85">
      <Download className="size-3.5" />
      Update available
    </button>
  )
}

export function UpdatesCard() {
  const info = useApp((s) => s.info!)
  const { found, phase, error } = useUpdate()
  const { configured, cannotInstall } = info.updates
  const cfg = info.config
  if (!configured) {
    return (
      <Card title="Updates">
        <p className="text-[12.5px] leading-relaxed text-text-2">Updates aren’t set up in this build. Official releases check for new versions and install them after you confirm.</p>
      </Card>
    )
  }
  const last = cfg.updateLastCheck ? `Last checked ${dateLabel(cfg.updateLastCheck.slice(0, 10), true)}.` : 'Not checked yet.'
  return (
    <Card title="Updates">
      <div className="flex flex-col gap-3 text-[13px]">
        <div className="flex items-center justify-between gap-6">
          <p className="text-text-2" role="status">
            {phase === 'checking' ? 'Checking…' : phase === 'installing' ? 'Downloading and checking the signature…' : phase === 'none' ? `You have the latest version. ${last}` : found ? null : last}
            {error && <span className="block text-red-400">{error}</span>}
          </p>
          <Btn onClick={() => void check()} disabled={phase === 'checking' || phase === 'installing'}>Check now</Btn>
        </div>
        {found && (
          <div className="rounded-xl border border-border bg-panel-2 p-3" aria-label="Available update">
            <p className="font-medium">Simple Budget {found.version} is available</p>
            {found.notes && <p className="mt-1 whitespace-pre-line text-[12.5px] leading-relaxed text-text-2">{found.notes}</p>}
            {cannotInstall && <p className="mt-1 text-[12.5px] text-text-2">{cannotInstall}</p>}
            <div className="mt-3 flex gap-2">
              {cannotInstall ? (
                <Btn variant="primary" onClick={() => void api.openHelp('releases').catch((e) => toast(errorMessage(e), 'error'))}>Open the releases page</Btn>
              ) : (
                <Btn variant="primary" onClick={() => void install()} disabled={phase === 'installing'}>Install and restart</Btn>
              )}
              {cfg.updatePostponed !== found.version && <Btn variant="ghost" onClick={() => void saveConfig({ updatePostponed: found.version })}>Not now</Btn>}
            </div>
            {!cannotInstall && <p className="mt-2 text-[12px] text-text-3">Simple Budget locks, keeps a copy of this profile’s data, installs the update and restarts. Your computer may ask for your password to install it.</p>}
          </div>
        )}
        <div className="flex items-center justify-between gap-6 border-t border-border pt-3">
          <p>Check automatically</p>
          <div className="w-40">
            <select aria-label="Check automatically" className={inputCls} value={cfg.updateCheckDays} onChange={(e) => void saveConfig({ updateCheckDays: Number(e.target.value) })}>
              <option value={0}>Never</option>
              <option value={1}>Every day</option>
              <option value={7}>Every week</option>
            </select>
          </div>
        </div>
        <div className="flex items-center justify-between gap-6">
          <div>
            <p>Channel</p>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-2">Beta gets new versions first and may have more bugs. Going back to Stable never installs an older version; you get the next Stable release that’s newer.</p>
          </div>
          <Segmented label="Update channel" value={cfg.updateChannel} onChange={(v) => void saveConfig({ updateChannel: v }).then(() => useUpdate.setState({ found: null, phase: 'idle' }))} options={[{ value: 'stable', label: 'Stable' }, { value: 'beta', label: 'Beta' }]} />
        </div>
      </div>
    </Card>
  )
}
