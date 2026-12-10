// Bank connections through the user's own Plaid keys: the setup wizard, connecting a bank with
// Hosted Link (in the browser), the connections list and automatic sync.

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Copy, ExternalLink, Landmark, Loader2, RefreshCw, Search } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { get, pref, refreshPlaid, reload, set, setPref, syncNow, toast, useApp } from './store'
import { close } from './Dialogs'
import { api, errorMessage, isCmdError } from '../lib/ipc'
import type { FoundInstitution, PlaidItem } from '../lib/types'
import { Btn, Field, IconBtn, Modal, Tip, cx, inputCls } from '../ui'
import { Card } from '../ui/page'

const ago = (iso: string | null) => {
  if (!iso) return 'never'
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function ErrorText({ e }: { e: unknown }) {
  if (!e) return null
  const hint = isCmdError(e) ? e.details : null
  return (
    <div role="alert" className="mt-3 rounded-lg border border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] p-3 text-[12.5px]">
      <p className="text-danger">{errorMessage(e)}</p>
      {hint && <p className="mt-1 text-text-2">{hint}</p>}
    </div>
  )
}

function HelpLink({ page, children }: { page: Parameters<typeof api.openHelp>[0]; children: React.ReactNode }) {
  return (
    <button type="button" className="inline-flex items-center gap-1 text-accent-ink hover:underline" onClick={() => api.openHelp(page).catch((e) => toast(errorMessage(e), 'error'))}>
      {children}
      <ExternalLink className="size-3" />
    </button>
  )
}

/** Starts the setup wizard first if this profile has no Plaid keys yet. */
export const connectBank = () => set({ dialog: { kind: get().plaid?.configured ? 'connect-bank' : 'plaid-setup' } })

// ---------- setup wizard ----------

export function PlaidSetupDialog() {
  const env = useApp((s) => s.plaid?.env ?? (s.profile === 'production' ? 'production' : 'sandbox'))
  const [step, setStep] = useState(0)
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const envName = env === 'production' ? 'Production' : 'Sandbox'

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.plaidSaveKeys(clientId, secret)
      setSecret('')
      await refreshPlaid()
      setStep(2)
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  const steps = [
    {
      title: 'Connect banks with your own Plaid account',
      body: (
        <div className="flex flex-col gap-3 text-[13px] leading-relaxed text-text-2">
          <p>
            Simple Budget connects to banks through <b className="text-text">Plaid</b>, using a free Plaid account that belongs to you. Your bank data goes from Plaid straight to this computer. There’s no Simple Budget server in between.
          </p>
          <ul className="flex list-disc flex-col gap-1.5 pl-5">
            <li>
              Plaid’s free <b className="text-text">Trial</b> plan lets you connect up to <b className="text-text">10 banks</b> in total. Removing a bank later doesn’t free its slot, so Simple Budget asks before each new connection.
            </li>
            <li>
              <b className="text-text">Sandbox</b> keys connect only to Plaid’s test banks, with fake data. Use them with the Plaid Sandbox profile to try things out.
            </li>
            <li>Your Plaid secret and bank tokens are kept only in this profile’s encrypted database, never in plain text.</li>
          </ul>
          <p>
            <HelpLink page="plaid_signup">Create a Plaid account</HelpLink> · <HelpLink page="plaid_trial">About Plaid plans</HelpLink>
          </p>
        </div>
      ),
      footer: (
        <Btn variant="primary" onClick={() => setStep(1)}>
          I have my keys
        </Btn>
      ),
    },
    {
      title: `Enter your ${envName} keys`,
      body: (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <p className="text-[13px] leading-relaxed text-text-2">
            This profile uses Plaid’s <b className="text-text">{envName}</b> environment. On <HelpLink page="plaid_keys">dashboard.plaid.com → Developers → Keys</HelpLink>, copy the client ID and the{' '}
            <b className="text-text">{envName.toLowerCase()}</b> secret.
          </p>
          <Field label="Client ID">
            <input className={cx(inputCls, 'font-mono')} autoFocus spellCheck={false} autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} />
          </Field>
          <Field label={`${envName} secret`} hint="Checked with a free Plaid call before it’s saved.">
            <input className={cx(inputCls, 'font-mono')} type="password" spellCheck={false} autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
          </Field>
          <ErrorText e={error} />
          <button type="submit" hidden />
        </form>
      ),
      footer: (
        <>
          <Btn onClick={() => setStep(0)}>Back</Btn>
          <Btn variant="primary" disabled={busy || !clientId.trim() || !secret.trim()} onClick={save}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            Check and save
          </Btn>
        </>
      ),
    },
    {
      title: 'Plaid is set up',
      body: (
        <div className="flex items-start gap-3 text-[13px] leading-relaxed text-text-2">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" />
          <p>Your keys work. Next, connect a bank: you’ll sign in to it on Plaid’s page in your browser, then come back here.</p>
        </div>
      ),
      footer: (
        <>
          <Btn onClick={close}>Later</Btn>
          <Btn variant="primary" onClick={() => set({ dialog: { kind: 'connect-bank' } })}>
            Connect a bank
          </Btn>
        </>
      ),
    },
  ]
  const s = steps[step]
  return (
    <Modal open onOpenChange={(o) => !o && !busy && close()} title={s.title} width={520} footer={s.footer}>
      {s.body}
    </Modal>
  )
}

// ---------- connecting a bank ----------

type Phase = { kind: 'choose' } | { kind: 'waiting'; linkToken: string; url: string; expires: number } | { kind: 'done'; message: string; ok: boolean }

export function ConnectBankDialog({ itemId }: { itemId?: string }) {
  const plaid = useApp((s) => s.plaid)
  const reconnect = itemId ? plaid?.items.find((i) => i.id === itemId) : undefined
  const production = plaid?.env === 'production'
  const used = plaid?.usage.productionItems ?? 0
  const limit = plaid?.trialItems ?? 10
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<FoundInstitution[] | null>(null)
  const [liabilities, setLiabilities] = useState(true)
  const [investments, setInvestments] = useState(false)
  const [agree, setAgree] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: 'choose' })
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const optional = reconnect ? [] : [...(liabilities ? ['liabilities'] : []), ...(investments ? ['investments'] : [])]
  const polling = useRef(false)

  const search = async () => {
    setError(null)
    try {
      setFound(await api.plaidSearch(query))
    } catch (e) {
      setError(e)
    }
  }

  const start = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.plaidLinkStart(optional, itemId ?? null, agree)
      setPhase({ kind: 'waiting', linkToken: r.linkToken, url: r.url, expires: new Date(r.expiration).getTime() })
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  // Poll Plaid every 3 seconds until the browser session finishes, the token expires, or the dialog closes.
  useEffect(() => {
    if (phase.kind !== 'waiting') return
    polling.current = true
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      if (!polling.current) return
      if (Date.now() > phase.expires) return setPhase({ kind: 'done', ok: false, message: 'The connection page expired. Start again when you’re ready.' })
      try {
        const r = await api.plaidLinkPoll(phase.linkToken, optional, itemId ?? null)
        if (!polling.current) return
        if (r.state === 'pending') {
          timer = setTimeout(tick, 3000)
          return
        }
        polling.current = false
        await reload().catch(() => {})
        await refreshPlaid().catch(() => {})
        if (r.state === 'exited') setPhase({ kind: 'done', ok: false, message: r.message ?? 'The connection was cancelled.' })
        else if (r.state === 'updated') setPhase({ kind: 'done', ok: true, message: `${reconnect?.institutionName ?? 'The bank'} is reconnected and synced.` })
        else {
          const n = r.report?.added ?? 0
          const parts = [`${r.institution} is connected${r.report ? ` with ${r.report.accounts} account${r.report.accounts === 1 ? '' : 's'} and ${n} transaction${n === 1 ? '' : 's'}` : ''}.`]
          if (r.syncError) parts.push(`The first sync didn’t finish (${r.syncError}); it will try again.`)
          if (r.duplicate) parts.push('This bank was already connected in this profile, so you may see its accounts twice. Remove the older connection in Settings.')
          setPhase({ kind: 'done', ok: true, message: parts.join(' ') })
        }
      } catch (e) {
        polling.current = false
        setError(e)
        setPhase({ kind: 'choose' })
      }
    }
    timer = setTimeout(tick, 2000)
    return () => {
      polling.current = false
      clearTimeout(timer)
    }
    // optional/itemId are fixed once waiting starts.
  }, [phase])

  if (phase.kind === 'waiting') {
    const { linkToken, url } = phase
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(url)
        toast('Link copied. Paste it into your browser’s address bar. It works only for this connection and expires soon.', 'success')
      } catch {
        toast('Couldn’t copy. Select the link below and copy it by hand.', 'error')
      }
    }
    return (
      <Modal
        open
        onOpenChange={(o) => !o && close()}
        title="Finish in your browser"
        description="Plaid’s page should open in your browser. Choose your bank and sign in there; this window updates when you’re done."
        width={460}
        footer={<Btn onClick={close}>Cancel</Btn>}
      >
        <div className="flex items-center gap-3 rounded-xl border border-border bg-panel-2 p-4 text-[13px] text-text-2">
          <Loader2 className="size-5 animate-spin text-accent-ink" />
          Waiting for Plaid…
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-text-2">
          <span>Didn’t open?</span>
          <Btn size="sm" variant="soft" onClick={() => api.plaidLinkReopen(linkToken).catch((e) => toast(errorMessage(e), 'error'))}>
            <ExternalLink className="size-3.5" /> Open again
          </Btn>
          <Btn size="sm" variant="soft" onClick={copy}>
            <Copy className="size-3.5" /> Copy link
          </Btn>
        </div>
        <p className="mt-2 select-text break-all font-mono text-[11.5px] text-text-3">{url}</p>
        {!itemId && <p className="mt-3 text-[12.5px] text-text-2">You can close this window. Simple Budget still adds the bank when you finish, if it’s open again within 6 hours.</p>}
        {plaid?.env === 'sandbox' && (
          <p className="mt-3 text-[12.5px] text-text-2">
            Sandbox test login: <code className="select-text font-mono">user_good</code> / <code className="select-text font-mono">pass_good</code>. <HelpLink page="plaid_sandbox">More test accounts</HelpLink>
          </p>
        )}
      </Modal>
    )
  }

  if (phase.kind === 'done')
    return (
      <Modal open onOpenChange={(o) => !o && close()} title={phase.ok ? 'Done' : 'Not connected'} width={460} footer={<Btn variant="primary" onClick={close}>OK</Btn>}>
        <div className="flex items-start gap-3 text-[13px] leading-relaxed text-text-2">
          {phase.ok ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" /> : <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warn" />}
          <p>{phase.message}</p>
        </div>
      </Modal>
    )

  const blocked = production && !reconnect && used >= limit
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={reconnect ? `Reconnect ${reconnect.institutionName}` : 'Connect a bank'}
      description={reconnect ? 'Sign in to the bank again on Plaid’s page. This keeps the same connection: it doesn’t use another Trial slot.' : 'You’ll choose your bank and sign in on Plaid’s page in your browser.'}
      width={540}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={busy || blocked || (production && !reconnect && !agree)} onClick={start}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            Open Plaid in browser
          </Btn>
        </>
      }
    >
      {!reconnect && (
        <div className="flex flex-col gap-4">
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-text-2">Already connected? Check first (optional)</p>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void search()
              }}
            >
              <input className={inputCls} placeholder="Bank name" value={query} onChange={(e) => setQuery(e.target.value)} />
              <Btn type="submit" disabled={query.trim().length < 2}>
                <Search className="size-4" /> Search
              </Btn>
            </form>
            {found && (
              <ul className="mt-2 max-h-[160px] overflow-y-auto rounded-lg border border-border">
                {found.length === 0 && <li className="p-3 text-[12.5px] text-text-3">No banks found. You can still search inside Plaid’s page.</li>}
                {found.map((f) => (
                  <li key={f.institutionId} className="flex items-center justify-between gap-3 border-b border-border px-3 py-2 text-[12.5px] last:border-0">
                    <span>{f.name}</span>
                    {f.connectedItem ? (
                      <Btn size="sm" variant="soft" onClick={() => set({ dialog: { kind: 'connect-bank', itemId: f.connectedItem! } })}>
                        Already connected · Reconnect
                      </Btn>
                    ) : (
                      <span className="text-text-3">Not connected yet</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-text-2">Also bring in (when the bank supports it)</p>
            <label className="flex items-start gap-2 py-1 text-[13px]">
              <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={liabilities} onChange={(e) => setLiabilities(e.target.checked)} />
              <span>
                Loan and credit card details <span className="text-text-3">(APR, minimum payment, due date: for the Debt page)</span>
              </span>
            </label>
            <label className="flex items-start gap-2 py-1 text-[13px]">
              <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={investments} onChange={(e) => setInvestments(e.target.checked)} />
              <span>
                Investment holdings and trades <span className="text-text-3">(for the Investments page)</span>
              </span>
            </label>
            <p className="mt-1 text-[12px] text-text-3">Each is a separate Plaid product. On paid Plaid plans they may be billed separately; check your plan on the Plaid dashboard.</p>
          </div>
          {production && (
            <div className={cx('rounded-xl border p-3 text-[12.5px] leading-relaxed', used >= (plaid?.warnAt ?? 8) ? 'border-[color-mix(in_oklab,var(--warn)_50%,transparent)] bg-[color-mix(in_oklab,var(--warn)_10%,transparent)]' : 'border-border bg-panel-2')}>
              {blocked ? (
                <p className="text-danger">All {limit} Trial connections have been used from this computer. Reconnect an existing bank instead, or check your plan on the Plaid dashboard.</p>
              ) : (
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
                  <span>
                    This uses <b>1 of your {limit}</b> Plaid Trial connections ({used} used from this computer). Removing the bank later <b>doesn’t</b> give the slot back.
                  </span>
                </label>
              )}
            </div>
          )}
        </div>
      )}
      <ErrorText e={error} />
    </Modal>
  )
}

// ---------- settings card ----------

function ItemRow({ item }: { item: PlaidItem }) {
  const [confirm, setConfirm] = useState<null | 'remove' | 'force'>(null)
  const production = useApp((s) => s.plaid?.env === 'production')
  const syncing = useApp((s) => s.syncing)
  const remove = async (force: boolean) => {
    try {
      await api.plaidRemoveItem(item.id, force)
      setConfirm(null)
      await refreshPlaid()
      await reload()
      toast(`${item.institutionName} disconnected. Its accounts and history stay.`, 'success')
    } catch (e) {
      if (!force) setConfirm('force')
      toast(errorMessage(e), 'error')
    }
  }
  return (
    <li className="flex items-center gap-3 border-b border-border py-3 first:pt-0 last:border-0 last:pb-0">
      <Landmark className="size-5 shrink-0 text-text-3" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium">{item.institutionName}</p>
        <p className={cx('text-[12px]', item.status === 'ok' ? 'text-text-3' : 'text-danger')}>
          {item.status === 'login_required' ? 'Needs you to sign in again' : item.status === 'error' ? (item.statusDetail ?? 'Last sync failed') : `${item.accounts} account${item.accounts === 1 ? '' : 's'} · synced ${ago(item.lastSuccessAt)}`}
        </p>
      </div>
      {item.status !== 'ok' && (
        <Btn size="sm" variant="soft" onClick={() => set({ dialog: { kind: 'connect-bank', itemId: item.id } })}>
          Reconnect
        </Btn>
      )}
      <Tip label="Sync now">
        <IconBtn label={`Sync ${item.institutionName}`} disabled={syncing} onClick={() => syncNow(item.id)}>
          <RefreshCw className={cx('size-4', syncing && 'animate-spin')} />
        </IconBtn>
      </Tip>
      <Btn size="sm" variant="ghost" onClick={() => setConfirm('remove')}>
        Remove
      </Btn>
      {confirm && (
        <Modal
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={`Disconnect ${item.institutionName}?`}
          description={
            confirm === 'force'
              ? 'Plaid couldn’t be reached or refused. Remove the connection from this computer anyway? It may stay active at Plaid until you remove it on the Plaid dashboard.'
              : `Simple Budget stops syncing it and deletes its access token. Its accounts and transaction history stay here.${production ? ' On Plaid’s Trial plan, the connection slot is not given back.' : ''}`
          }
          width={460}
          footer={
            <>
              <Btn onClick={() => setConfirm(null)}>Cancel</Btn>
              <Btn variant="danger" onClick={() => remove(confirm === 'force')}>
                {confirm === 'force' ? 'Remove anyway' : 'Disconnect'}
              </Btn>
            </>
          }
        />
      )}
    </li>
  )
}

export function ConnectionsCard() {
  const { plaid, profile } = useApp(useShallow((s) => ({ plaid: s.plaid, profile: s.profile, prefs: s.data?.prefs })))
  const [forget, setForget] = useState(false)
  const hours = pref('sync', { hours: 6 }).hours
  if (profile === 'demo')
    return (
      <Card title="Bank connections">
        <p className="text-[12.5px] leading-relaxed text-text-2">The demo profile can’t connect banks. To connect, lock and open the Plaid Sandbox profile (test banks) or My accounts.</p>
      </Card>
    )
  if (!plaid) return null
  const used = plaid.usage.productionItems
  return (
    <Card
      title="Bank connections"
      actions={
        plaid.configured && (
          <Btn size="sm" variant="primary" onClick={() => set({ dialog: { kind: 'connect-bank' } })}>
            Connect a bank
          </Btn>
        )
      }
    >
      {!plaid.configured ? (
        <div className="flex items-center justify-between gap-4">
          <p className="text-[12.5px] leading-relaxed text-text-2">Connect banks through your own free Plaid account. You can also add accounts by hand or import files without Plaid.</p>
          <Btn variant="primary" onClick={() => set({ dialog: { kind: 'plaid-setup' } })}>
            Set up Plaid…
          </Btn>
        </div>
      ) : (
        <>
          {plaid.items.length === 0 ? <p className="text-[12.5px] text-text-2">No banks connected yet.</p> : <ul>{plaid.items.map((i) => <ItemRow key={i.id} item={i} />)}</ul>}
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-3 text-[12.5px] text-text-2">
            <span>
              Plaid {plaid.env === 'production' ? 'Production' : 'Sandbox'} keys <code className="font-mono">{plaid.clientIdHint}</code>
            </span>
            {plaid.env === 'production' && (
              <span className={cx(used >= plaid.warnAt && 'font-medium text-warn')}>
                {used} of {plaid.trialItems} Trial connections used from this computer
              </span>
            )}
            <label className="flex items-center gap-2">
              Sync every
              <select className={cx(inputCls, 'h-7 w-[110px]')} value={hours} onChange={(e) => setPref('sync', { hours: Number(e.target.value) })}>
                {[1, 3, 6, 12, 24, 0].map((h) => (
                  <option key={h} value={h}>
                    {h === 0 ? 'Only by hand' : `${h} hour${h > 1 ? 's' : ''}`}
                  </option>
                ))}
              </select>
            </label>
            <span className="flex-1" />
            <Btn size="sm" variant="ghost" onClick={() => set({ dialog: { kind: 'plaid-setup' } })}>
              Replace keys…
            </Btn>
            <Btn size="sm" variant="ghost" onClick={() => setForget(true)}>
              Forget keys…
            </Btn>
          </div>
        </>
      )}
      {forget && (
        <Modal
          open
          onOpenChange={(o) => !o && setForget(false)}
          title="Forget your Plaid keys?"
          description="Syncing stops until you enter keys again. Your bank connections stay and work again with the same keys."
          width={440}
          footer={
            <>
              <Btn onClick={() => setForget(false)}>Cancel</Btn>
              <Btn
                variant="danger"
                onClick={async () => {
                  await api.plaidForgetKeys().catch((e) => toast(errorMessage(e), 'error'))
                  setForget(false)
                  await refreshPlaid()
                }}
              >
                Forget keys
              </Btn>
            </>
          }
        />
      )}
    </Card>
  )
}

// ---------- title bar button and automatic sync ----------

export function SyncButton() {
  const { plaid, syncing } = useApp(useShallow((s) => ({ plaid: s.plaid, syncing: s.syncing })))
  if (!plaid?.configured || plaid.items.length === 0) return null
  const last = plaid.items.map((i) => i.lastSuccessAt).filter(Boolean).sort().at(0) ?? null
  const trouble = plaid.items.some((i) => i.status !== 'ok')
  return (
    <IconBtn label={syncing ? 'Syncing…' : trouble ? 'A bank needs attention · Sync now' : `Synced ${ago(last)} · Sync now`} disabled={syncing} onClick={() => syncNow()}>
      <span className="relative inline-flex">
        <RefreshCw className={cx('size-4', syncing && 'animate-spin')} />
        {trouble && <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-danger ring-2 ring-bg" />}
      </span>
    </IconBtn>
  )
}

/** Adds banks finished in the browser after their dialog closed (or while the app was closed). */
async function resumeLinks() {
  const { plaid, dialog, phase } = get()
  if (phase !== 'open' || !plaid?.pendingLinks || dialog?.kind === 'connect-bank') return
  const done = await api.plaidResume().catch(() => [])
  if (get().phase !== 'open') return
  for (const r of done) if (r.state === 'connected') toast(`${r.institution} is connected.${r.syncError ? ' Its first sync will try again.' : ''}`, 'success')
  if (done.length) {
    await reload().catch(() => {})
    await refreshPlaid().catch(() => {})
  }
}

/** Syncs when a connection is older than the chosen interval: on unlock and every 10 minutes after. Polling only; nothing listens. */
export function useAutoSync() {
  useEffect(() => {
    const resume = setInterval(resumeLinks, 60_000)
    const check = () => {
      const { phase, plaid, syncing } = get()
      const hours = pref('sync', { hours: 6 }).hours
      if (phase !== 'open' || syncing || !plaid?.configured || !hours) return
      const due = plaid.items.some((i) => i.status === 'ok' && (!i.lastSyncAt || Date.now() - new Date(i.lastSyncAt).getTime() > hours * 3_600_000))
      if (due) void syncNow(null, true)
    }
    const first = setTimeout(check, 5000)
    const id = setInterval(check, 10 * 60_000)
    const unsub = useApp.subscribe((s, prev) => {
      if (s.plaid && !prev.plaid) setTimeout(() => void resumeLinks().then(check), 2000)
    })
    return () => {
      clearInterval(resume)
      clearTimeout(first)
      clearInterval(id)
      unsub()
    }
  }, [])
}
