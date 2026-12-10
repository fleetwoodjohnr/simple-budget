import { set } from './store'

/** Kept in localStorage (not the encrypted profile) so it applies before the first paint and on the lock screen. */
export type ThemePref = 'light' | 'dark' | 'system'
const KEY = 'simple-budget-theme'
const DARK = '(prefers-color-scheme: dark)'

export function storedTheme(): ThemePref {
  const v = localStorage.getItem(KEY)
  return v === 'light' || v === 'dark' ? v : 'system'
}

let current: ThemePref = 'system'

export function applyTheme(pref: ThemePref) {
  current = pref
  localStorage.setItem(KEY, pref)
  const dark = pref === 'dark' || (pref === 'system' && matchMedia(DARK).matches)
  document.documentElement.classList.toggle('dark', dark)
  set({ dark })
}

export function startTheme() {
  applyTheme(storedTheme())
  matchMedia(DARK).addEventListener('change', () => current === 'system' && applyTheme('system'))
}
