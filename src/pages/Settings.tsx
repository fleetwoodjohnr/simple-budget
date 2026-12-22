import { useEffect, useState, type ReactNode } from 'react'
import { KeyRound, Monitor, Moon, ShieldCheck, Sun } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { lock, refreshInfo, reload, set, setPref, toast, useApp, openData } from '../app/store'
import { BIO_NAME, PROFILE_LABEL } from '../app/Lock'
import { applyTheme, storedTheme, type ThemePref } from '../app/theme'
import { api, errorMessage } from '../lib/ipc'
import type { AppConfig, BackupInfo, BackupSchedule, SuiteClient, SuiteLogEntry } from '../lib/types'
import { type PendingPrefs, dateLabel, today as todayFn } from '../lib/finance'
import { Btn, Field, Modal, Segmented, Switch, inputCls } from '../ui'
import { Card, Page } from '../ui/page'
import { ConnectionsCard } from '../app/bank'
import { UpdatesCard } from '../app/updates'

function Row({ title, text, children }: { title: ReactNode; text?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b border-border py-3 first:pt-0 last:border-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-[13px] font-medium">{title}</p>
        {text && <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-2">{text}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}

/** A small form dialog that runs `submit` and shows its error inline. */
function FormDialog({ title, description, fields, submitLabel, danger, onSubmit, onClose }: {
  title: string
  description?: ReactNode
  fields: { key: string; label: string; type?: string; hint?: string }[]
  submitLabel: string
  danger?: boolean
  onSubmit: (v: Record<string, string>) => Promise<void>
  onClose: () => void
}) {
  const [v, setV] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      await onSubmit(v)
      onClose()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={description}
      width={440}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant={danger ? 'danger' : 'primary'} disabled={busy} onClick={run}>
            {submitLabel}
          </Btn>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void run()
        }}
      >
        {fields.map((f, i) => (
          <Field key={f.key} label={f.label} hint={f.hint}>
            <input className={inputCls} type={f.type ?? 'password'} autoFocus={i === 0} autoComplete="off" value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
          </Field>
        ))}
        {error && (
          <p role="alert" className="text-[12.5px] text-danger">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

type Form = 'password' | 'removePassword' | 'pin' | 'recovery' | 'delete' | 'resetDemo' | null

function Security() {
  const { info, profile } = useApp(useShallow((s) => ({ info: s.info!, profile: s.profile! })))
  const lockInfo = info.profiles.find((p) => p.profile === profile)!.lock
  const [form, setForm] = useState<Form>(null)
  const cfg = info.config
  const saveConfig = async (c: Partial<AppConfig>) => {
    await api.setConfig({ ...cfg, ...c }).catch((e) => toast(errorMessage(e), 'error'))
    await refreshInfo()
  }
  const close = () => setForm(null)
  const after = async (msg: string) => {
    await refreshInfo()
    toast(msg, 'success')
  }
  const match = (v: Record<string, string>) => {
    if ((v.password ?? '') !== (v.confirm ?? '')) throw new Error('The new passwords don’t match.')
  }

  return (
    <Card title={<span className="flex items-center gap-2"><ShieldCheck className="size-4 text-accent-ink" />Security</span>}>
      <Row
        title="App password"
        text={lockInfo.hasPassword ? 'Your data can only be opened with the password (or recovery code).' : info.keyring ? 'Off. The encryption key is in your system keychain, so anyone signed in to this computer can open Simple Budget.' : 'Required on this computer.'}
      >
        {lockInfo.hasPassword && info.keyring && <Btn onClick={() => setForm('removePassword')}>Remove</Btn>}
        <Btn onClick={() => setForm('password')}>{lockInfo.hasPassword ? 'Change…' : 'Set a password…'}</Btn>
      </Row>
      <Row title="PIN" text={info.keyring ? 'A quicker way to unlock. It works only on this computer and turns off after 5 wrong tries.' : 'Needs a system keychain, which isn’t available here.'}>
        {lockInfo.hasPin && <Btn onClick={() => api.setPin(null).then(() => after('PIN removed'), (e) => toast(errorMessage(e), 'error'))}>Remove</Btn>}
        <Btn disabled={!info.keyring} onClick={() => setForm('pin')}>
          {lockInfo.hasPin ? 'Change…' : 'Set a PIN…'}
        </Btn>
      </Row>
      {info.keyring && (info.biometric || lockInfo.hasBiometric) && (
        <Row
          title={BIO_NAME[info.os] ?? 'Fingerprint or face'}
          text={
            info.biometric
              ? 'Unlock with your fingerprint or face. It’s weaker than the app password: a copy of the database key is kept in your system keychain, so anyone who can use your signed-in account and its keychain could open your data without the password.'
              : 'Not available on this computer right now, but its copy of the database key is still in your system keychain. Turn it off to remove the copy.'
          }
        >
          {info.biometric ? (
            <Switch label={`Unlock with ${BIO_NAME[info.os] ?? 'fingerprint or face'}`} checked={lockInfo.hasBiometric} onChange={(on) => api.setBiometric(on).then(() => after(on ? 'Turned on' : 'Turned off'), (e) => toast(errorMessage(e), 'error'))} />
          ) : (
            <Btn onClick={() => api.setBiometric(false).then(() => after('Turned off'), (e) => toast(errorMessage(e), 'error'))}>Turn off</Btn>
          )}
        </Row>
      )}
      <Row title="Recovery code" text="Opens your data if you forget the password or the keychain is reset. Making a new one replaces the old one.">
        <Btn onClick={() => setForm('recovery')}>
          <KeyRound className="size-4" /> New recovery code…
        </Btn>
      </Row>
      <Row title="Lock after inactivity" text="Locking closes the database and clears your data from the window.">
        <select className={`${inputCls} w-[140px]`} aria-label="Lock after inactivity" value={cfg.autoLockMinutes} onChange={(e) => saveConfig({ autoLockMinutes: Number(e.target.value) })}>
          {[1, 5, 15, 30, 60, 240, 0].map((m) => (
            <option key={m} value={m}>
              {m === 0 ? 'Never' : m < 60 ? `${m} minute${m > 1 ? 's' : ''}` : `${m / 60} hour${m > 60 ? 's' : ''}`}
            </option>
          ))}
        </select>
      </Row>
      <Row title="Lock when the computer sleeps">
        <Switch label="Lock when the computer sleeps" checked={cfg.lockOnSleep} onChange={(lockOnSleep) => saveConfig({ lockOnSleep })} />
      </Row>
      {!info.keyring && <p className="mt-3 rounded-lg bg-panel-2 p-3 text-[12px] text-text-2">System keychain unavailable{info.keyringError ? `: ${info.keyringError}` : ''}.</p>}

      {form === 'password' && (
        <FormDialog
          title={lockInfo.hasPassword ? 'Change app password' : 'Set an app password'}
          description="At least 8 characters. Your data is re-protected with it right away."
          fields={[...(lockInfo.hasPassword ? [{ key: 'current', label: 'Current password' }] : []), { key: 'password', label: 'New password' }, { key: 'confirm', label: 'Confirm new password' }]}
          submitLabel="Save password"
          onSubmit={async (v) => {
            match(v)
            await api.setPassword(v.current ?? null, v.password ?? '')
            await after('Password saved')
          }}
          onClose={close}
        />
      )}
      {form === 'removePassword' && (
        <FormDialog
          title="Remove app password"
          description="The encryption key moves to your system keychain, and Simple Budget will open without asking."
          fields={[{ key: 'current', label: 'Current password' }]}
          submitLabel="Remove password"
          onSubmit={async (v) => {
            await api.setPassword(v.current ?? '', null)
            await after('Password removed')
          }}
          onClose={close}
        />
      )}
      {form === 'pin' && (
        <FormDialog
          title="Set a PIN"
          fields={[{ key: 'password', label: 'PIN (4 to 12 digits)' }, { key: 'confirm', label: 'Confirm PIN' }]}
          submitLabel="Save PIN"
          onSubmit={async (v) => {
            match(v)
            await api.setPin(v.password ?? '')
            await after('PIN saved')
          }}
          onClose={close}
        />
      )}
      {form === 'recovery' && (
        <FormDialog
          title="Make a new recovery code"
          description="The old code stops working."
          fields={lockInfo.hasPassword ? [{ key: 'current', label: 'Current password' }] : []}
          submitLabel="Make new code"
          onSubmit={async (v) => {
            const code = await api.newRecoveryCode(v.current ?? null)
            set({ dialog: { kind: 'recovery', code } })
          }}
          onClose={close}
        />
      )}
    </Card>
  )
}

function Profiles() {
  const { info, profile } = useApp(useShallow((s) => ({ info: s.info!, profile: s.profile! })))
  const [form, setForm] = useState<Form>(null)
  return (
    <Card title="Profiles">
      <Row title={`Open: ${PROFILE_LABEL[profile]}`} text="Demo, Sandbox and your real accounts are separate encrypted databases that never mix.">
        <Btn onClick={() => lock()}>Switch profile…</Btn>
      </Row>
      {profile === 'demo' && (
        <Row title="Reset demo data" text="Replaces the demo database with a fresh copy.">
          <Btn onClick={() => setForm('resetDemo')}>Reset…</Btn>
        </Row>
      )}
      <Row title={`Delete the ${PROFILE_LABEL[profile]} profile`} text="Deletes its database, backups and keys from this computer. This can’t be undone.">
        <Btn variant="danger" onClick={() => setForm('delete')}>
          Delete…
        </Btn>
      </Row>
      {form === 'delete' && (
        <FormDialog
          title={`Delete ${PROFILE_LABEL[profile]}?`}
          description={`Everything in this profile is erased. Type “${profile}” to confirm.`}
          fields={[{ key: 'confirm', label: 'Profile name', type: 'text' }]}
          submitLabel="Delete profile"
          danger
          onSubmit={async (v) => {
            await api.deleteProfile(profile, v.confirm ?? '')
            set({ data: null })
            await refreshInfo()
            const left = useApp.getState().info!.profiles.some((p) => p.lock.exists)
            set({ phase: left ? 'locked' : 'welcome', profile: null, page: 'overview' })
          }}
          onClose={() => setForm(null)}
        />
      )}
      {form === 'resetDemo' && (
        <FormDialog
          title="Reset demo data?"
          description={info.keyring ? 'Your changes to the demo data are lost.' : 'Your changes are lost. Choose a password for the new demo profile.'}
          fields={info.keyring ? [] : [{ key: 'password', label: 'Password for the new demo profile' }]}
          submitLabel="Reset"
          danger
          onSubmit={async (v) => {
            const code = await api.resetDemo(v.password ?? null)
            await openData('demo')
            set({ page: 'overview', dialog: { kind: 'recovery', code } })
          }}
          onClose={() => setForm(null)}
        />
      )}
    </Card>
  )
}

function PendingCard() {
  const p = useApp((s) => s.data!.pending)
  // Saved, then reloaded: every total, budget and dashboard recalculates from the new choice.
  const save = (next: Partial<PendingPrefs>) => void setPref('pending', { ...p, ...next }).then(reload)
  return (
    <Card title="Pending transactions">
      <Row title="Count in totals" text="Pending transactions are your bank’s not-yet-final charges and deposits. Counting them shows spending and budgets as soon as you spend. Bank balances are never changed either way.">
        <Segmented
          label="Count in totals"
          value={p.include ? 'all' : 'posted'}
          onChange={(v) => save({ include: v === 'all' })}
          options={[
            { value: 'all', label: 'Pending and posted' },
            { value: 'posted', label: 'Only posted' },
          ]}
        />
      </Row>
      <Row title="Mark pending transactions" text="A “Pending” label in the transaction list.">
        <Switch label="Mark pending transactions" checked={p.badges} onChange={(badges) => save({ badges })} />
      </Row>
      <Row title="List pending transactions first" text="Pending transactions as a group above the rest of the list.">
        <Switch label="List pending transactions first" checked={p.separate} onChange={(separate) => save({ separate })} />
      </Row>
      <Row title="Match posted transactions to pending ones" text="When the bank posts a pending transaction, it takes the pending one’s place with your category, notes, tags and splits, at the final amount. Off: posted transactions arrive as new ones, without your edits.">
        <Switch label="Match posted transactions to pending ones" checked={p.reconcile} onChange={(reconcile) => save({ reconcile })} />
      </Row>
    </Card>
  )
}

function Appearance() {
  const [theme, setTheme] = useState<ThemePref>(storedTheme())
  return (
    <Card title="Appearance">
      <Row title="Theme">
        <Segmented
          label="Theme"
          value={theme}
          onChange={(t) => {
            setTheme(t)
            applyTheme(t)
          }}
          options={[
            { value: 'light', label: <span className="flex items-center gap-1.5"><Sun className="size-3.5" />Light</span> },
            { value: 'dark', label: <span className="flex items-center gap-1.5"><Moon className="size-3.5" />Dark</span> },
            { value: 'system', label: <span className="flex items-center gap-1.5"><Monitor className="size-3.5" />System</span> },
          ]}
        />
      </Row>
      <Row title="Sidebar" text="Reorder pages or hide the ones you don’t use.">
        <Btn onClick={() => set({ dialog: { kind: 'nav' } })}>Customize…</Btn>
      </Row>
      <Row title="Keyboard shortcuts">
        <Btn onClick={() => set({ dialog: { kind: 'shortcuts' } })}>Show…</Btn>
      </Row>
    </Card>
  )
}

function LiveQuotes() {
  const [st, setSt] = useState<{ configured: boolean; symbols: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const refresh = () => void api.quotesStatus().then(setSt, () => {})
  useEffect(refresh, [])
  if (!st) return null
  return (
    <Card title="Live stock prices">
      <Row
        title={st.configured ? 'Finnhub key saved' : 'Off'}
        text={
          <>
            Shows live prices for your holdings on Investments, using your own free key from Finnhub. Only the ticker symbols you hold
            {st.symbols ? ` (${st.symbols} now)` : ''} are sent to Finnhub, never amounts, accounts or names. The key stays in this profile’s encrypted database.{' '}
            <button type="button" className="font-medium text-accent-ink hover:underline" onClick={() => void api.openHelp(st.configured ? 'finnhub_keys' : 'finnhub_signup')}>
              {st.configured ? 'Your Finnhub dashboard' : 'Get a free key'}
            </button>
          </>
        }
      >
        {st.configured && (
          <Btn variant="ghost" onClick={() => api.quotesForgetKey().then(() => (toast('Live prices turned off'), refresh()), (e) => toast(errorMessage(e), 'error'))}>
            Remove key
          </Btn>
        )}
        <Btn onClick={() => setAdding(true)}>{st.configured ? 'Replace key…' : 'Add key…'}</Btn>
      </Row>
      {adding && (
        <FormDialog
          title="Add a Finnhub API key"
          description="Sign up free at finnhub.io, then copy the API Key from its dashboard (not the Secret). Simple Budget checks it with one price request before saving it."
          fields={[{ key: 'key', label: 'API key', type: 'password' }]}
          submitLabel="Check and save"
          onSubmit={async (v) => {
            await api.quotesSaveKey(v.key ?? '')
            toast('Live prices turned on')
            refresh()
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </Card>
  )
}

/** Apps paired through the Simple Suite link (docs/SIMPLE_SUITE_LINK.md), and what they did. */
function ConnectedApps() {
  const [clients, setClients] = useState<SuiteClient[] | null>(null)
  const [log, setLog] = useState<SuiteLogEntry[] | null>(null)
  const load = () => {
    api.suiteClients().then(setClients, () => setClients([]))
    if (log) void api.suiteLog().then(setLog)
  }
  useEffect(load, [])
  const active = (clients ?? []).filter((c) => !c.revokedAt)
  const when = (t: string | null) => (t ? dateLabel(t.slice(0, 10), true) : 'never')
  const revoke = (c: SuiteClient) =>
    api.suiteRevoke(c.id).then(
      () => (toast(`${c.name} is disconnected.`, 'success'), load()),
      (e) => toast(errorMessage(e), 'error'),
    )
  return (
    <Card title="Connected apps">
      <p className="mb-3 text-[12.5px] leading-relaxed text-text-2">
        Apps you allowed to read this profile’s data, like Simple Viz for building dashboards. They connect only on this computer, while Simple Budget is open and unlocked, and never see your bank sign-ins.
      </p>
      {clients && !active.length && <p className="text-[13px] text-text-2">No apps are connected. To connect Simple Viz, choose Connect → Simple Budget in it.</p>}
      {active.map((c) => (
        <Row key={c.id} title={c.name} text={`${c.scopes.includes('dashboards') ? 'Reads your data and publishes dashboards' : 'Reads your data'} · allowed ${when(c.createdAt)} · last used ${when(c.lastUsedAt)}`}>
          <Btn onClick={() => void revoke(c)}>Disconnect</Btn>
        </Row>
      ))}
      <details className="mt-3" onToggle={(e) => e.currentTarget.open && void api.suiteLog().then(setLog)}>
        <summary className="cursor-pointer text-[12.5px] font-medium text-text-2">Activity</summary>
        {log && !log.length && <p className="mt-2 text-[12.5px] text-text-2">Nothing yet.</p>}
        {!!log?.length && (
          <ul className="mt-2 max-h-56 overflow-y-auto text-[12px]">
            {log.map((l, i) => (
              <li key={i} className={l.ok ? 'text-text-2' : 'text-danger'}>
                {new Date(l.at).toLocaleString()} · {l.client} · {l.op}
                {l.detail ? ` ${l.detail}` : ''}
                {l.ok ? '' : ' (refused)'}
              </li>
            ))}
          </ul>
        )}
      </details>
    </Card>
  )
}

export function Settings() {
  const info = useApp((s) => s.info!)
  return (
    <Page title="Settings">
      <div className="flex max-w-[760px] flex-col gap-3">
        <ConnectionsCard />
        <PendingCard />
        <ConnectedApps />
        <LiveQuotes />
        <Card title="Organizing">
          <div className="flex flex-wrap gap-2">
            <Btn onClick={() => set({ dialog: { kind: 'categories' } })}>Categories…</Btn>
            <Btn onClick={() => set({ dialog: { kind: 'merchants' } })}>Merchants…</Btn>
            <Btn onClick={() => set({ dialog: { kind: 'rules' } })}>Rules…</Btn>
          </div>
        </Card>
        <Security />
        <Backups />
        <Appearance />
        <Profiles />
        <UpdatesCard />
        <Card title="About">
          <Row title={`Simple Budget ${info.version}`} text={`Local-first and private: your financial data stays in an encrypted database on this computer. The app talks to your bank connection provider (Plaid) only when you connect or sync a bank. With a Finnhub key, it sends the ticker symbols you hold to Finnhub for live prices.${info.updates.configured ? ' Update checks ask GitHub for the newest version number; they send no financial data.' : ''}`}>
            <span />
          </Row>
        </Card>
      </div>
    </Page>
  )
}

const EVERY: Record<BackupSchedule['everyDays'], string> = { 0: 'Off', 1: 'Every day', 7: 'Every week', 30: 'Every month' }

function Backups() {
  const version = useApp((s) => s.data?.version)
  const [sched, setSched] = useState<BackupSchedule | null>(null)
  const [dialog, setDialog] = useState<'create' | 'auto' | { file: string } | null>(null)
  useEffect(() => void api.backupSchedule().then(setSched, () => {}), [version, dialog])
  const restore = async () => {
    try {
      const file = await api.backupPick()
      if (file) setDialog({ file })
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
  }
  return (
    <Card title="Backups">
      <Row title="Back up now" text="An encrypted copy of this profile, locked with a password you choose. Keep the password safe: without it the backup can’t be opened.">
        <Btn onClick={() => setDialog('create')}>Back up…</Btn>
      </Row>
      <Row title="Restore from a backup" text="Replaces everything in this profile with the backup’s data. A copy of your current data is kept in the profile’s backups folder first.">
        <Btn onClick={() => void restore()}>Restore…</Btn>
      </Row>
      <Row
        title="Automatic backups"
        text={sched && sched.everyDays ? `${EVERY[sched.everyDays]} to ${sched.dir}, keeping the newest ${sched.keep}.${sched.last ? ` Last: ${dateLabel(sched.last.slice(0, 10), true)}.` : ''} Bank connections aren’t included.` : 'Off. Simple Budget can save a backup to a folder you choose, such as a synced or external drive.'}
      >
        <Btn onClick={() => setDialog('auto')}>Set up…</Btn>
      </Row>
      {dialog === 'create' && <CreateBackup close={() => setDialog(null)} />}
      {dialog === 'auto' && sched && <AutoBackup sched={sched} close={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && <RestoreBackup file={dialog.file} close={() => setDialog(null)} />}
    </Card>
  )
}

function CreateBackup({ close }: { close: () => void }) {
  const [pw, setPw] = useState('')
  const [confirm, setConfirm] = useState('')
  const [connections, setConnections] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    if (pw !== confirm) return setError('The passwords don’t match.')
    setBusy(true)
    setError(null)
    try {
      if (await api.backupCreate(pw, connections)) {
        toast('Backup saved', 'success')
        close()
      } else setBusy(false)
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="Back up this profile"
      description="The backup is encrypted with this password, separately from your app password."
      width={460}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={busy || !pw} onClick={() => void run()}>
            Save backup…
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Backup password" hint="At least 8 characters.">
          <input className={inputCls} type="password" autoComplete="new-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
        <Field label="Confirm password">
          <input className={inputCls} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <div className="flex items-start justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
          <div>
            <p className="text-[13px] font-medium">Include bank connections</p>
            <p className="mt-0.5 text-[12px] text-text-2">Your Plaid keys and bank access tokens, protected only by this backup’s password. Turn on only to move to another computer; otherwise restoring keeps the connections this profile already has.</p>
          </div>
          <Switch label="Include bank connections" checked={connections} onChange={setConnections} />
        </div>
        {error && (
          <p role="alert" className="text-[12.5px] text-danger">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function RestoreBackup({ file, close }: { file: string; close: () => void }) {
  const [pw, setPw] = useState('')
  const [info, setInfo] = useState<BackupInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const step = async (f: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await f()
    } catch (e) {
      setError(errorMessage(e))
    }
    setBusy(false)
  }
  const check = () => step(async () => setInfo(await api.backupInspect(pw)))
  const restore = () =>
    step(async () => {
      await api.backupRestore(pw)
      await reload()
      toast('Backup restored', 'success')
      close()
    })
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="Restore from a backup"
      description={file}
      width={480}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          {info ? (
            <Btn variant="danger" disabled={busy} onClick={() => void restore()}>
              Replace my data
            </Btn>
          ) : (
            <Btn variant="primary" disabled={busy || !pw} onClick={() => void check()}>
              Check backup
            </Btn>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Backup password">
          <input
            className={inputCls}
            type="password"
            autoComplete="off"
            autoFocus
            value={pw}
            disabled={!!info}
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && pw && !info && void check()}
          />
        </Field>
        {info && (
          <div className="rounded-lg border border-border px-3 py-2.5 text-[12.5px]">
            <p>
              Made {dateLabel(info.createdAt.slice(0, 10), true)} by Simple Budget {info.appVersion}, from the “{PROFILE_LABEL[info.profile]}” profile. {info.transactions.toLocaleString()} transactions. Checked: the file is complete and undamaged.
            </p>
            <p className="mt-2 text-text-2">
              {info.connections
                ? 'It includes bank connections, which replace the ones this profile has now.'
                : 'It doesn’t include bank connections: banks it shares with this profile keep their current connection; any others will need connecting again (on a Plaid Trial, each new connection uses one of your 10 Items).'}
            </p>
            <p className="mt-2 font-medium text-danger">Everything in this profile is replaced with the backup’s data. A copy of what’s there now is kept in the profile’s backups folder.</p>
          </div>
        )}
        {error && (
          <p role="alert" className="text-[12.5px] text-danger">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function AutoBackup({ sched, close }: { sched: BackupSchedule; close: () => void }) {
  const [s, setS] = useState(sched)
  const [pw, setPw] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (pw !== confirm) return setError('The passwords don’t match.')
    try {
      await api.setBackupSchedule(s, pw || null)
      toast(s.everyDays ? 'Automatic backups are on' : 'Automatic backups are off', 'success')
      close()
      if (s.everyDays) void runDueBackup()
    } catch (e) {
      setError(errorMessage(e))
    }
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title="Automatic backups"
      description="Made while Simple Budget is open and unlocked. They don’t include bank connections."
      width={480}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" onClick={() => void save()}>
            Save
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="How often">
          <select className={inputCls} value={s.everyDays} onChange={(e) => setS({ ...s, everyDays: Number(e.target.value) as BackupSchedule['everyDays'] })}>
            {([0, 1, 7, 30] as const).map((d) => (
              <option key={d} value={d}>
                {EVERY[d]}
              </option>
            ))}
          </select>
        </Field>
        {s.everyDays > 0 && (
          <>
            <Field label="Folder">
              <div className="flex gap-2">
                <input className={inputCls} readOnly value={s.dir ?? ''} placeholder="No folder chosen" />
                <Btn onClick={() => void api.backupPickFolder().then((dir) => dir && setS({ ...s, dir }))}>Choose…</Btn>
              </div>
            </Field>
            <Field label="Keep the newest" hint="Older automatic backups in that folder are deleted. Other files are never touched.">
              <input className={inputCls} type="number" min={1} max={100} value={s.keep} onChange={(e) => setS({ ...s, keep: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} />
            </Field>
            <Field label={sched.hasPassword ? 'New backup password (leave blank to keep the current one)' : 'Backup password'} hint="Stored inside your encrypted data so backups can run on their own. You need it to restore.">
              <input className={inputCls} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
            </Field>
            {pw && (
              <Field label="Confirm password">
                <input className={inputCls} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </Field>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-[12.5px] text-danger">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}

/** Makes an automatic backup if one is due; a failure raises a notification (once a day). */
async function runDueBackup() {
  try {
    const name = await api.backupRunDue()
    if (name) toast(`Automatic backup saved: ${name}`, 'success')
  } catch (e) {
    await api.notify('backup', `backup-failed:${todayFn()}`, 'Automatic backup failed', errorMessage(e)).catch(() => {})
  }
}

/** Checks for a due automatic backup when a profile opens, then every hour while it stays open. */
export function useAutoBackup() {
  const open = useApp((s) => (s.data ? s.profile : null))
  useEffect(() => {
    if (!open) return
    void runDueBackup()
    const t = setInterval(() => void runDueBackup(), 60 * 60 * 1000)
    return () => clearInterval(t)
  }, [open])
}
