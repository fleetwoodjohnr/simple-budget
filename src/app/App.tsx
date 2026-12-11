import { Component, useEffect, type ReactNode } from 'react'
import { AlertCircle, CheckCircle2, Info, Loader2 } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { boot, get, lock, toast, useApp } from './store'
import { handleKeydown } from './commands'
import { errorMessage } from '../lib/ipc'
import { Btn, TooltipProvider } from '../ui'
import { LockScreen } from './Lock'
import { Shell } from './Shell'
import { Dialogs } from './Dialogs'
import { useAutoSync } from './bank'
import { useBudgetAlerts } from '../pages/Budgets'
import { useForecastAlerts } from '../pages/CashFlow'
import { useGoalAlerts } from '../pages/Goals'
import { useAutoBackup } from '../pages/Settings'
import { useUpdateCheck } from './updates'

function Toasts() {
  const toasts = useApp((s) => s.toasts)
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-8 z-[120] flex flex-col items-center gap-2" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="slide-up pointer-events-auto flex max-w-[620px] items-center gap-2.5 rounded-xl bg-[#1c1c22] px-4 py-2.5 text-[13px] text-white shadow-[0_12px_32px_-8px_rgb(0_0_0/0.45)] dark:bg-[#2a2a30]">
          {t.kind === 'success' ? <CheckCircle2 className="size-4 shrink-0 text-emerald-400" /> : t.kind === 'error' ? <AlertCircle className="size-4 shrink-0 text-red-400" /> : <Info className="size-4 shrink-0 text-sky-300" />}
          {t.message}
          {t.action && (
            <button
              type="button"
              className="ml-1 shrink-0 rounded-md px-2 py-0.5 font-medium text-emerald-300 hover:bg-white/10"
              onClick={() => {
                useApp.setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) }))
                t.action?.run()
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

/**
 * Locks after the configured idle time, and after the computer slept: a 15-second timer that fires
 * minutes late means the machine was suspended.
 * ponytail: sleep is inferred from timer drift; a screen lock without sleep is caught only by the idle
 * timeout. Add native session events (logind / WTS / NSWorkspace, as in Simple Connect) if that matters.
 */
function useAutoLock() {
  useEffect(() => {
    let last = Date.now()
    let tick = Date.now()
    const touch = () => (last = Date.now())
    const events = ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const
    events.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }))
    const id = setInterval(() => {
      const now = Date.now()
      const { phase, info } = get()
      const slept = now - tick > 60_000
      tick = now
      if (phase !== 'open' || !info) return
      const idle = info.config.autoLockMinutes > 0 && now - last > info.config.autoLockMinutes * 60_000
      if ((slept && info.config.lockOnSleep) || idle) void lock()
    }, 15_000)
    return () => {
      clearInterval(id)
      events.forEach((e) => window.removeEventListener(e, touch, { capture: true }))
    }
  }, [])
}

export function App() {
  const { phase } = useApp(useShallow((s) => ({ phase: s.phase })))
  useEffect(() => {
    boot().catch((e) => toast(errorMessage(e), 'error'))
    window.addEventListener('keydown', handleKeydown, true)
    // The webview's own context menu (reload, inspect) isn't useful here; text fields keep theirs.
    const ctx = (e: MouseEvent) => !(e.target as HTMLElement).closest('input, textarea') && e.preventDefault()
    window.addEventListener('contextmenu', ctx)
    return () => {
      window.removeEventListener('keydown', handleKeydown, true)
      window.removeEventListener('contextmenu', ctx)
    }
  }, [])
  useAutoLock()
  useAutoSync()
  useBudgetAlerts()
  useForecastAlerts()
  useGoalAlerts()
  useAutoBackup()
  useUpdateCheck()
  return (
    <TooltipProvider>
      <Crash>
        {phase === 'loading' ? (
          <div className="flex h-full items-center justify-center text-text-3">
            <Loader2 className="size-5 animate-spin" aria-label="Loading" />
          </div>
        ) : phase === 'open' ? (
          <Shell />
        ) : (
          <LockScreen />
        )}
        <Dialogs />
      </Crash>
      <Toasts />
    </TooltipProvider>
  )
}

/** A bug in one view shouldn't leave a blank window: say so, and offer a way back. */
class Crash extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <AlertCircle className="size-6 text-danger" />
        <p className="text-[15px] font-semibold">Something went wrong in Simple Budget</p>
        <p className="max-w-[520px] select-text font-mono text-[12px] text-text-2">{this.state.error.message}</p>
        <Btn variant="primary" onClick={() => void lock().finally(() => location.reload())}>
          Lock and reload
        </Btn>
      </div>
    )
  }
}
