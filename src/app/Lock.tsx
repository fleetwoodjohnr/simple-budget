import { useState, type FormEvent, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ArrowLeft, FlaskConical, KeyRound, Landmark, Loader2, Lock, Sparkles } from 'lucide-react'
import { useApp, openData, refreshInfo, set } from './store'
import { api, errorMessage } from '../lib/ipc'
import type { Profile } from '../lib/types'
import { Btn, Field, Segmented, inputCls, cx } from '../ui'
import { Logo } from './Shell'

export const PROFILE_LABEL: Record<Profile, string> = { demo: 'Demo data', sandbox: 'Plaid Sandbox', production: 'My accounts' }

const PROFILE_INFO: Record<Profile, { icon: typeof Sparkles; title: string; text: string }> = {
  demo: { icon: Sparkles, title: 'Explore with demo data', text: 'Two years of realistic, made-up transactions, budgets and accounts. Nothing is connected.' },
  sandbox: { icon: FlaskConical, title: 'Try Plaid Sandbox', text: 'Connect Plaid’s test banks with your own Sandbox keys. Test data only.' },
  production: { icon: Landmark, title: 'Track my real accounts', text: 'Connect your banks with your own Plaid keys, or import files and enter accounts by hand.' },
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto bg-workspace p-6">
      <div className="fade-in w-[460px] max-w-full rounded-2xl border border-border bg-panel p-8 shadow-[var(--shadow-pop)]">{children}</div>
    </div>
  )
}

function Header({ title, text }: { title: string; text: string }) {
  return (
    <div className="mb-6 flex flex-col items-center text-center">
      <Logo size={44} />
      <h1 className="mt-4 text-[20px] font-semibold tracking-[-0.01em]">{title}</h1>
      <p className="mt-1.5 text-[13px] leading-relaxed text-text-2">{text}</p>
    </div>
  )
}

function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="mt-3 text-[12.5px] text-danger">
      {error}
    </p>
  ) : null
}

/** First run, or adding another profile. */
function CreateProfile({ onBack }: { onBack?: () => void }) {
  const info = useApp((s) => s.info)!
  const [profile, setProfile] = useState<Profile | null>(null)
  const [usePassword, setUsePassword] = useState(!info.keyring)
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const free = (['demo', 'sandbox', 'production'] as Profile[]).filter((p) => !info.profiles.find((x) => x.profile === p)?.lock.exists)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!profile) return
    if (usePassword && pw !== pw2) return setError('The passwords don’t match.')
    setBusy(true)
    setError(null)
    try {
      const code = await api.createProfile(profile, usePassword ? pw : null)
      await openData(profile)
      set({ dialog: { kind: 'recovery', code } })
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  if (!profile)
    return (
      <Frame>
        <Header title="Welcome to Simple Budget" text="Private budgeting that stays on this computer, encrypted. No subscription and no account with us." />
        <div className="flex flex-col gap-2">
          {free.map((p) => {
            const m = PROFILE_INFO[p]
            return (
              <button key={p} onClick={() => setProfile(p)} className="flex items-start gap-3 rounded-xl border border-border p-3.5 text-left transition-colors hover:border-accent hover:bg-accent-soft">
                <m.icon className="mt-0.5 size-5 shrink-0 text-accent-ink" />
                <span>
                  <span className="block text-[13.5px] font-semibold">{m.title}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-relaxed text-text-2">{m.text}</span>
                </span>
              </button>
            )
          })}
        </div>
        {onBack && (
          <Btn variant="ghost" className="mt-4 w-full" onClick={onBack}>
            Back to unlock
          </Btn>
        )}
      </Frame>
    )

  return (
    <Frame>
      <Header title={PROFILE_INFO[profile].title} text="Your data is kept in an encrypted database on this computer." />
      <form onSubmit={submit} className="flex flex-col gap-3">
        {info.keyring ? (
          <label className="flex items-start gap-2.5 rounded-xl border border-border p-3 text-[12.5px] leading-relaxed text-text-2">
            <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={usePassword} onChange={(e) => setUsePassword(e.target.checked)} />
            <span>
              <span className="block font-medium text-text">Require an app password</span>
              Without one, the encryption key is kept in your system keychain and Simple Budget opens when you sign in to this computer. With one, the data can’t be opened without it.
            </span>
          </label>
        ) : (
          <p className="rounded-xl border border-border bg-panel-2 p-3 text-[12.5px] leading-relaxed text-text-2">
            No system keychain is available{info.keyringError ? ` (${info.keyringError})` : ''}, so an app password is required to protect the encryption key.
          </p>
        )}
        {usePassword && (
          <>
            <Field label="App password" hint="At least 8 characters. If you forget it, only the recovery code shown next can open your data.">
              <input className={inputCls} type="password" autoFocus autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
            </Field>
            <Field label="Confirm password">
              <input className={inputCls} type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
            </Field>
          </>
        )}
        <ErrorText error={error} />
        <div className="mt-2 flex gap-2">
          <Btn type="button" variant="ghost" onClick={() => setProfile(null)} disabled={busy}>
            <ArrowLeft className="size-4" /> Back
          </Btn>
          <Btn type="submit" variant="primary" className="flex-1" disabled={busy || (usePassword && pw.length < 8)}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {busy ? (profile === 'demo' ? 'Creating demo data…' : 'Creating…') : 'Create'}
          </Btn>
        </div>
      </form>
    </Frame>
  )
}

type Method = 'keyring' | 'password' | 'pin' | 'recovery' | 'biometric'
export const BIO_NAME: Record<string, string> = { macos: 'Touch ID', windows: 'Windows Hello' }

function Unlock({ onCreate }: { onCreate: () => void }) {
  const { info, last } = useApp(useShallow((s) => ({ info: s.info!, last: s.profile })))
  const existing = info.profiles.filter((p) => p.lock.exists)
  const [profile, setProfile] = useState<Profile>(last && existing.some((p) => p.profile === last) ? last : existing[0].profile)
  const lockInfo = existing.find((p) => p.profile === profile)!.lock
  const first = (l: typeof lockInfo): Method => (info.biometric && l.hasBiometric ? 'biometric' : l.hasPassword ? 'password' : 'keyring')
  const [method, setMethod] = useState<Method>(first(lockInfo))
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const needsSecret = method !== 'keyring' && method !== 'biometric'
  const bio = BIO_NAME[info.os] ?? 'fingerprint or face'

  function pick(p: Profile) {
    setProfile(p)
    const l = existing.find((x) => x.profile === p)!.lock
    setMethod(first(l))
    setSecret('')
    setError(null)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.unlock(profile, method, needsSecret ? secret : null)
      setSecret('')
      await openData(profile)
    } catch (err) {
      setError(errorMessage(err))
      await refreshInfo().catch(() => {})
      setBusy(false)
    }
  }

  const label = method === 'pin' ? 'PIN' : method === 'recovery' ? 'Recovery code' : 'App password'
  return (
    <Frame>
      <Header title="Simple Budget is locked" text={needsSecret ? 'Unlock to see your finances.' : 'Your data is protected by your system keychain.'} />
      {existing.length > 1 && (
        <div className="mb-4 flex justify-center">
          <Segmented label="Profile" value={profile} onChange={pick} options={existing.map((p) => ({ value: p.profile, label: PROFILE_LABEL[p.profile] }))} />
        </div>
      )}
      <form onSubmit={submit} className="flex flex-col gap-3">
        {needsSecret && (
          <Field label={label} hint={method === 'recovery' ? 'The code you saved when you set up this profile. Spaces and dashes don’t matter.' : undefined}>
            <input
              className={cx(inputCls, method === 'recovery' && 'font-mono uppercase tracking-wider')}
              type={method === 'recovery' ? 'text' : 'password'}
              inputMode={method === 'pin' ? 'numeric' : undefined}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </Field>
        )}
        <ErrorText error={error} />
        <Btn type="submit" variant="primary" size="lg" disabled={busy || (needsSecret && !secret)}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />}
          {method === 'biometric' ? `Unlock with ${bio}` : 'Unlock'}
        </Btn>
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-[12.5px]">
          {method !== 'password' && lockInfo.hasPassword && (
            <button type="button" className="text-accent-ink hover:underline" onClick={() => (setMethod('password'), setSecret(''))}>
              Use app password
            </button>
          )}
          {method !== 'biometric' && info.biometric && lockInfo.hasBiometric && (
            <button type="button" className="text-accent-ink hover:underline" onClick={() => (setMethod('biometric'), setSecret(''))}>
              Use {bio}
            </button>
          )}
          {method !== 'pin' && lockInfo.hasPin && (
            <button type="button" className="text-accent-ink hover:underline" onClick={() => (setMethod('pin'), setSecret(''))}>
              Use PIN
            </button>
          )}
          {method !== 'recovery' && (
            <button type="button" className="flex items-center gap-1 text-accent-ink hover:underline" onClick={() => (setMethod('recovery'), setSecret(''))}>
              <KeyRound className="size-3.5" /> Use recovery code
            </button>
          )}
          {!lockInfo.hasPassword && method !== 'keyring' && (
            <button type="button" className="text-accent-ink hover:underline" onClick={() => (setMethod('keyring'), setSecret(''))}>
              Unlock with the system keychain
            </button>
          )}
        </div>
      </form>
      {existing.length < 3 && (
        <button onClick={onCreate} className="mt-6 w-full text-center text-[12.5px] text-text-3 hover:text-text">
          Set up another profile…
        </button>
      )}
    </Frame>
  )
}

export function LockScreen() {
  const phase = useApp((s) => s.phase)
  const [creating, setCreating] = useState(false)
  if (phase === 'welcome' || creating) return <CreateProfile onBack={phase === 'locked' ? () => setCreating(false) : undefined} />
  return <Unlock onCreate={() => setCreating(true)} />
}
