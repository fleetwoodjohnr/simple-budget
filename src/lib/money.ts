// Money is integer minor units (cents) end to end. Formatting and parsing use string arithmetic, never
// floating point, so $0.10 + $0.20 is exactly $0.30.

/** 123456 → "$1,234.56"; -5 → "-$0.05". `sign: 'always'` adds "+" to positive amounts. */
export function formatMoney(cents: number, opts: { sign?: 'auto' | 'always'; currency?: string; whole?: boolean } = {}): string {
  const neg = cents < 0
  const abs = Math.abs(Math.trunc(cents))
  const dollars = Math.floor(abs / 100)
  const rest = abs % 100
  const int = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const sym = !opts.currency || opts.currency === 'USD' ? '$' : `${opts.currency} `
  const body = opts.whole ? `${sym}${rest >= 50 ? String(dollars + 1).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : int}` : `${sym}${int}.${String(rest).padStart(2, '0')}`
  if (neg && (abs > 0)) return `-${body}`
  return opts.sign === 'always' && abs > 0 ? `+${body}` : body
}

/** Compact form for chart axes and tiles: $1.2k, $3.4M. */
export function formatCompact(cents: number): string {
  const d = Math.abs(cents) / 100
  const s = cents < 0 ? '-' : ''
  if (d >= 1e6) return `${s}$${(d / 1e6).toFixed(d >= 1e7 ? 0 : 1)}M`
  if (d >= 1e4) return `${s}$${(d / 1e3).toFixed(0)}k`
  if (d >= 1e3) return `${s}$${(d / 1e3).toFixed(1)}k`
  return `${s}$${d.toFixed(0)}`
}

/**
 * Parses what a person types ("1,234.5", "$-12", "(45.00)") into cents. Returns null if it isn't an
 * amount. Rounds half away from zero past two decimals, like the Rust side.
 */
export function parseMoney(text: string): number | null {
  let t = text.trim().replace(/[$,\s]/g, '')
  let neg = false
  if (/^\(.*\)$/.test(t)) {
    neg = true
    t = t.slice(1, -1)
  }
  if (t.startsWith('-')) {
    neg = !neg
    t = t.slice(1)
  } else if (t.startsWith('+')) t = t.slice(1)
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t)
  if (!m || (m[1] === '' && !m[2])) return null
  const frac = (m[2] ?? '').padEnd(3, '0')
  let cents = Number(m[1] || '0') * 100 + Number(frac.slice(0, 2))
  if (Number(frac[2]) >= 5) cents += 1
  if (!Number.isSafeInteger(cents)) return null
  return neg ? -cents : cents
}

/** Cents → the plain decimal text an input field shows ("-1234.50"). */
export function toDecimal(cents: number): string {
  const abs = Math.abs(cents)
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}
