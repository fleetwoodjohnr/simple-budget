import type { ComponentType } from 'react'
import type { Page } from '../app/store'
import { Overview } from './Overview'
import { Accounts } from './Accounts'
import { Settings } from './Settings'
import { Pending } from './Pending'

export const PAGE_VIEWS: Record<Page, ComponentType> = {
  overview: Overview,
  transactions: Pending,
  accounts: Accounts,
  budgets: Pending,
  cashflow: Pending,
  recurring: Pending,
  subscriptions: Pending,
  goals: Pending,
  debt: Pending,
  networth: Pending,
  investments: Pending,
  reports: Pending,
  dashboards: Pending,
  settings: Settings,
}
