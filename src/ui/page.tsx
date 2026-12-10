import type { ReactNode } from 'react'
import { cx } from '.'
import { formatMoney } from '../lib/money'

export function Page({ title, subtitle, actions, children, wide }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cx('mx-auto px-7 pb-10 pt-6', wide ? 'max-w-[1600px]' : 'max-w-[1240px]')}>
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.015em]">{title}</h1>
          {subtitle && <p className="mt-0.5 text-[13px] text-text-2">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  )
}

export function Card({ title, actions, children, className, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={cx('rounded-xl border border-border bg-panel', className)}>
      {(title || actions) && (
        <div className="flex min-h-11 items-center justify-between gap-3 border-b border-border px-4 py-2">
          <h2 className="text-[13px] font-semibold">{title}</h2>
          {actions && <div className="flex items-center gap-1">{actions}</div>}
        </div>
      )}
      <div className={pad ? 'p-4' : undefined}>{children}</div>
    </section>
  )
}

export function Kpi({ label, value, detail, tone }: { label: ReactNode; value: ReactNode; detail?: ReactNode; tone?: 'good' | 'bad' }) {
  return (
    <div className="rounded-xl border border-border bg-panel px-4 py-3.5">
      <p className="text-[12px] font-medium text-text-2">{label}</p>
      <p className={cx('mt-1 text-[22px] font-semibold tabular tracking-[-0.01em]', tone === 'good' && 'text-success', tone === 'bad' && 'text-danger')}>{value}</p>
      {detail && <p className="mt-0.5 text-[12px] text-text-3">{detail}</p>}
    </div>
  )
}

/** An amount, green when money comes in. */
export function Amount({ cents, className, signed = true }: { cents: number; className?: string; signed?: boolean }) {
  return <span className={cx('tabular whitespace-nowrap', signed && cents > 0 && 'text-success', className)}>{formatMoney(cents, { sign: signed ? 'always' : 'auto' })}</span>
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      {icon && <div className="mb-3 text-text-3 [&>svg]:size-8">{icon}</div>}
      <p className="text-[14px] font-semibold">{title}</p>
      {children && <p className="mt-1 max-w-[420px] text-[12.5px] leading-relaxed text-text-2">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
