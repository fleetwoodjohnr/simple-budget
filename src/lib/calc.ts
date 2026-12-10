// Calculated fields: a small expression language evaluated by this interpreter, never by JavaScript.
// Expressions work on groups (a month, a category…): [Field] is that field's total for the group,
// SUM/AVG/MIN/MAX/MEDIAN/COUNT/COUNTD aggregate a field explicitly. Only the functions below exist;
// there are no variables, property access, loops or user-defined functions, and input size and
// nesting are limited.
//
//   Savings Rate   = IF([Income] > 0, ([Income] - [Spending]) / [Income] * 100, NULL)
//   Monthly avg    = [Spending] / MONTHS()

export type Value = number | string | boolean | null

export type Node =
  | { t: 'lit'; v: Value }
  | { t: 'field'; name: string }
  | { t: 'un'; op: '-' | 'NOT'; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'call'; fn: string; args: Node[] }

export class CalcError extends Error {}

const MAX_LEN = 2000
const MAX_DEPTH = 32
const MAX_NODES = 500

/** name → [min args, max args, aggregate (its argument must be a field)] */
const FUNCS: Record<string, [number, number, boolean?]> = {
  ABS: [1, 1],
  ROUND: [1, 2],
  FLOOR: [1, 1],
  CEILING: [1, 1],
  SQRT: [1, 1],
  POWER: [2, 2],
  MOD: [2, 2],
  IF: [2, 3],
  IFNULL: [2, 2],
  ISNULL: [1, 1],
  TODAY: [0, 0],
  YEAR: [1, 1],
  MONTH: [1, 1],
  DAY: [1, 1],
  DATEDIFF: [3, 3],
  MONTHS: [0, 0],
  DAYS: [0, 0],
  SUM: [1, 1, true],
  AVG: [1, 1, true],
  MEDIAN: [1, 1, true],
  COUNTD: [1, 1, true],
  COUNT: [0, 1, true],
  // One argument: the aggregate; more: the smallest/largest of the values.
  MIN: [1, 32],
  MAX: [1, 32],
}
export const FUNCTIONS = Object.keys(FUNCS)

type Tok = { k: 'num' | 'str' | 'field' | 'id' | 'op'; v: string; at: number }

function lex(src: string): Tok[] {
  if (src.length > MAX_LEN) throw new CalcError(`An expression can be at most ${MAX_LEN} characters.`)
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    const at = i
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)/.exec(src.slice(i))
      if (!m) throw new CalcError(`Unexpected “${c}” at ${i + 1}.`)
      out.push({ k: 'num', v: m[0], at })
      i += m[0].length
    } else if (c === '"') {
      let s = ''
      i++
      for (;;) {
        if (i >= src.length) throw new CalcError('A text value is missing its closing quote.')
        if (src[i] === '"') {
          if (src[i + 1] === '"') (s += '"'), (i += 2)
          else break
        } else s += src[i++]
      }
      i++
      out.push({ k: 'str', v: s, at })
    } else if (c === '[') {
      const end = src.indexOf(']', i)
      if (end < 0) throw new CalcError('A field name is missing its closing ].')
      const name = src.slice(i + 1, end).trim()
      if (!name || name.length > 100) throw new CalcError('Field names go in brackets, like [Income].')
      out.push({ k: 'field', v: name, at })
      i = end + 1
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!
      out.push({ k: 'id', v: m[0].toUpperCase(), at })
      i += m[0].length
    } else {
      const two = src.slice(i, i + 2)
      const op = ['<=', '>=', '<>', '!='].includes(two) ? two : '+-*/^(),=<>&%'.includes(c) ? c : null
      if (!op) throw new CalcError(`Unexpected “${c}” at ${i + 1}.`)
      out.push({ k: 'op', v: op === '!=' ? '<>' : op, at })
      i += op.length
    }
  }
  return out
}

const BIN: Record<string, number> = { OR: 1, AND: 2, '=': 4, '<>': 4, '<': 4, '<=': 4, '>': 4, '>=': 4, '&': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '^': 9 }

/** Parses an expression into a tree, refusing anything outside the language. */
export function parse(src: string): Node {
  const toks = lex(src)
  if (!toks.length) throw new CalcError('The expression is empty.')
  let p = 0
  let nodes = 0
  const node = <N extends Node>(n: N): N => {
    if (++nodes > MAX_NODES) throw new CalcError('The expression is too long.')
    return n
  }
  const peek = () => toks[p]
  const next = () => toks[p++]
  const expect = (v: string) => {
    const t = next()
    if (!t || t.k !== 'op' || t.v !== v) throw new CalcError(t ? `Expected “${v}” at ${t.at + 1}.` : `Expected “${v}” at the end.`)
  }
  const binOp = (t: Tok | undefined) => (t && ((t.k === 'op' && t.v in BIN) || (t.k === 'id' && (t.v === 'AND' || t.v === 'OR'))) ? t.v : null)

  function expr(min: number, depth: number): Node {
    if (depth > MAX_DEPTH) throw new CalcError('The expression is nested too deeply.')
    let left = unary(depth)
    for (let op = binOp(peek()); op && BIN[op] >= min; op = binOp(peek())) {
      next()
      // Left-associative throughout, as in spreadsheets (2^3^2 = 64).
      const right = expr(BIN[op] + 1, depth + 1)
      left = node({ t: 'bin', op, a: left, b: right })
    }
    return left
  }
  function unary(depth: number): Node {
    if (depth > MAX_DEPTH) throw new CalcError('The expression is nested too deeply.')
    const t = peek()
    // Unary minus binds tighter than ^, as in spreadsheets (-2^2 = 4).
    if (t?.k === 'op' && t.v === '-') {
      next()
      return node({ t: 'un', op: '-', a: unary(depth + 1) })
    }
    if (t?.k === 'op' && t.v === '+') {
      next()
      return unary(depth + 1)
    }
    if (t?.k === 'id' && t.v === 'NOT') {
      next()
      return node({ t: 'un', op: 'NOT', a: expr(3, depth + 1) })
    }
    return atom(depth)
  }
  function atom(depth: number): Node {
    const t = next()
    if (!t) throw new CalcError('The expression ends too early.')
    if (t.k === 'num') return node({ t: 'lit', v: Number(t.v) })
    if (t.k === 'str') return node({ t: 'lit', v: t.v })
    if (t.k === 'field') return node({ t: 'field', name: t.v })
    if (t.k === 'op' && t.v === '(') {
      const e = expr(1, depth + 1)
      expect(')')
      return e
    }
    if (t.k === 'id') {
      if (t.v === 'TRUE' || t.v === 'FALSE') return node({ t: 'lit', v: t.v === 'TRUE' })
      if (t.v === 'NULL') return node({ t: 'lit', v: null })
      const spec = FUNCS[t.v]
      if (!spec) throw new CalcError(`There’s no function called ${t.v}.`)
      expect('(')
      const args: Node[] = []
      if (!(peek()?.k === 'op' && peek()!.v === ')'))
        for (;;) {
          args.push(expr(1, depth + 1))
          if (peek()?.k === 'op' && peek()!.v === ',') next()
          else break
        }
      expect(')')
      if (args.length < spec[0] || args.length > spec[1]) throw new CalcError(`${t.v} takes ${spec[0] === spec[1] ? spec[0] : `${spec[0]} to ${spec[1]}`} argument${spec[1] === 1 ? '' : 's'}.`)
      if ((spec[2] || ((t.v === 'MIN' || t.v === 'MAX') && args.length === 1)) && args.some((a) => a.t !== 'field'))
        throw new CalcError(`${t.v} takes a field, like ${t.v}([Amount]).`)
      return node({ t: 'call', fn: t.v, args })
    }
    throw new CalcError(`Unexpected “${t.v}” at ${t.at + 1}.`)
  }

  const tree = expr(1, 0)
  if (p < toks.length) throw new CalcError(`Unexpected “${toks[p].v}” at ${toks[p].at + 1}.`)
  return tree
}

/** Field names an expression reads. */
export function refs(n: Node, out = new Set<string>()): Set<string> {
  if (n.t === 'field') out.add(n.name.toLowerCase())
  else if (n.t === 'un') refs(n.a, out)
  else if (n.t === 'bin') (refs(n.a, out), refs(n.b, out))
  else if (n.t === 'call') n.args.forEach((a) => refs(a, out))
  return out
}

/** What an expression can see of one group of rows. */
export interface Scope {
  /** [Field] alone: the field's default total for the group, or another calculated field's value. */
  field(name: string): Value
  /** SUM([Field]) and the other aggregates over the group's rows. */
  agg(fn: 'SUM' | 'AVG' | 'MIN' | 'MAX' | 'MEDIAN' | 'COUNTD' | 'COUNT', name: string | null): Value
  months(): number
  days(): number
  today: string
}

const num = (v: Value): number | null => (v === null ? null : typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : Number.isFinite(Number(v)) && v.trim() !== '' ? Number(v) : null)
const truthy = (v: Value) => v !== null && v !== false && v !== 0 && v !== ''
const date = (v: Value) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v : null)
const utc = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)))

function cmp(a: Value, b: Value): number | null {
  if (a === null || b === null) return null
  const x = num(a)
  const y = num(b)
  if (typeof a !== 'string' && typeof b !== 'string' && x !== null && y !== null) return x - y
  const s = String(a)
  const t = String(b)
  return s < t ? -1 : s > t ? 1 : 0
}

/** Evaluates a parsed expression for one group. Errors in the data give null, never an exception. */
export function evaluate(n: Node, s: Scope): Value {
  switch (n.t) {
    case 'lit':
      return n.v
    case 'field':
      return s.field(n.name)
    case 'un': {
      const v = evaluate(n.a, s)
      if (n.op === 'NOT') return v === null ? null : !truthy(v)
      const x = num(v)
      return x === null ? null : -x
    }
    case 'bin': {
      if (n.op === 'AND') return truthy(evaluate(n.a, s)) && truthy(evaluate(n.b, s))
      if (n.op === 'OR') return truthy(evaluate(n.a, s)) || truthy(evaluate(n.b, s))
      const a = evaluate(n.a, s)
      const b = evaluate(n.b, s)
      if (n.op === '&') return `${a ?? ''}${b ?? ''}`
      if (['=', '<>', '<', '<=', '>', '>='].includes(n.op)) {
        const c = cmp(a, b)
        if (c === null) return null
        return n.op === '=' ? c === 0 : n.op === '<>' ? c !== 0 : n.op === '<' ? c < 0 : n.op === '<=' ? c <= 0 : n.op === '>' ? c > 0 : c >= 0
      }
      const x = num(a)
      const y = num(b)
      if (x === null || y === null) return null
      const r = n.op === '+' ? x + y : n.op === '-' ? x - y : n.op === '*' ? x * y : n.op === '/' ? (y === 0 ? null : x / y) : n.op === '%' ? (y === 0 ? null : x % y) : x ** y
      return r === null || !Number.isFinite(r) ? null : r
    }
    case 'call':
      return call(n.fn, n.args, s)
  }
}

function call(fn: string, args: Node[], s: Scope): Value {
  const fieldName = (a: Node) => (a.t === 'field' ? a.name : null)
  if (fn === 'SUM' || fn === 'AVG' || fn === 'MEDIAN' || fn === 'COUNTD') return s.agg(fn, fieldName(args[0]))
  if (fn === 'COUNT') return s.agg('COUNT', args[0] ? fieldName(args[0]) : null)
  if ((fn === 'MIN' || fn === 'MAX') && args.length === 1) return s.agg(fn, fieldName(args[0]))
  if (fn === 'IF') return truthy(evaluate(args[0], s)) ? evaluate(args[1], s) : args[2] ? evaluate(args[2], s) : null
  if (fn === 'IFNULL') return evaluate(args[0], s) ?? evaluate(args[1], s)
  if (fn === 'ISNULL') return evaluate(args[0], s) === null
  if (fn === 'TODAY') return s.today
  if (fn === 'MONTHS') return s.months()
  if (fn === 'DAYS') return s.days()
  const v = args.map((a) => evaluate(a, s))
  if (fn === 'YEAR' || fn === 'MONTH' || fn === 'DAY') {
    const d = date(v[0])
    return d === null ? null : Number(fn === 'YEAR' ? d.slice(0, 4) : fn === 'MONTH' ? d.slice(5, 7) : d.slice(8, 10))
  }
  if (fn === 'DATEDIFF') {
    const unit = String(v[0] ?? '').toLowerCase()
    const a = date(v[1])
    const b = date(v[2])
    if (!a || !b) return null
    if (unit === 'day' || unit === 'days') return Math.round((utc(b) - utc(a)) / 86_400_000)
    const months = (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7))
    if (unit === 'month' || unit === 'months') return months
    if (unit === 'year' || unit === 'years') return Math.trunc(months / 12)
    return null
  }
  const xs = v.map(num)
  if (xs.some((x) => x === null)) return null
  const [x, y] = xs as number[]
  switch (fn) {
    case 'ABS':
      return Math.abs(x)
    case 'ROUND': {
      const p = 10 ** Math.max(-6, Math.min(6, Math.trunc(y ?? 0)))
      return Math.round(x * p) / p
    }
    case 'FLOOR':
      return Math.floor(x)
    case 'CEILING':
      return Math.ceil(x)
    case 'SQRT':
      return x < 0 ? null : Math.sqrt(x)
    case 'POWER': {
      const r = x ** y
      return Number.isFinite(r) ? r : null
    }
    case 'MOD':
      return y === 0 ? null : x % y
    case 'MIN':
      return Math.min(...(xs as number[]))
    case 'MAX':
      return Math.max(...(xs as number[]))
  }
  return null
}

/**
 * Checks a set of calculated fields against the fields they may use: every [name] must be a field or
 * another calculated field, and no field may depend on itself. Returns an error per field name.
 */
export function check(calcs: { name: string; expr: string }[], fields: string[]): Map<string, string> {
  const errors = new Map<string, string>()
  const known = new Set(fields.map((f) => f.toLowerCase()))
  const deps = new Map<string, Set<string>>()
  for (const c of calcs) {
    try {
      deps.set(c.name.toLowerCase(), refs(parse(c.expr)))
    } catch (e) {
      errors.set(c.name, (e as Error).message)
    }
  }
  for (const c of calcs) {
    const d = deps.get(c.name.toLowerCase())
    if (!d) continue
    const unknown = [...d].find((r) => !known.has(r) && !deps.has(r))
    if (unknown) {
      errors.set(c.name, `There’s no field called [${unknown}].`)
      continue
    }
    // Depth-first search for a path back to this field.
    const seen = new Set<string>()
    const stack = [...d]
    while (stack.length) {
      const r = stack.pop()!
      if (r === c.name.toLowerCase()) {
        errors.set(c.name, 'This field depends on itself (through other calculated fields).')
        break
      }
      if (seen.has(r)) continue
      seen.add(r)
      stack.push(...(deps.get(r) ?? []))
    }
  }
  return errors
}
