import { useState, type ReactNode } from 'react'
import { KeyRound, Monitor, Moon, ShieldCheck, Sun } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { lock, refreshInfo, set, toast, useApp, openData } from '../app/store'
import { PROFILE_LABEL } from '../app/Lock'
import { applyTheme, storedTheme, type ThemePref } from '../app/theme'
import { api, errorMessage } from '../lib/ipc'
import type { AppConfig } from '../lib/types'
import { Btn, Field, Modal, Segmented, Switch, inputCls } from '../ui'
import { Card, Page } from '../ui/page'
import { ConnectionsCard } from '../app/bank'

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

export function Settings() {
  const info = useApp((s) => s.info!)
  return (
    <Page title="Settings">
      <div className="flex max-w-[760px] flex-col gap-3">
        <ConnectionsCard />
        <Card title="Organizing">
          <div className="flex flex-wrap gap-2">
            <Btn onClick={() => set({ dialog: { kind: 'categories' } })}>Categories…</Btn>
            <Btn onClick={() => set({ dialog: { kind: 'merchants' } })}>Merchants…</Btn>
            <Btn onClick={() => set({ dialog: { kind: 'rules' } })}>Rules…</Btn>
          </div>
        </Card>
        <Security />
        <Appearance />
        <Profiles />
        <Card title="About">
          <Row title={`Simple Budget ${info.version}`} text="Local-first and private: your financial data stays in an encrypted database on this computer. Nothing is sent anywhere except to your bank connection provider when you connect a bank.">
            <span />
          </Row>
        </Card>
      </div>
    </Page>
  )
}
