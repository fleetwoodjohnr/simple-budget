import type { ComponentType } from 'react'
import type { Page } from '../app/store'
import { Dashboards, Overview } from './Dashboards'
import { Reports } from './Reports'
import { Recurring, Subscriptions } from './Recurring'
import { CashFlow } from './CashFlow'
import { Accounts } from './Accounts'
import { Settings } from './Settings'
import { Transactions } from './Transactions'
import { Budgets } from './Budgets'
import { Pending } from './Pending'

export const PAGE_VIEWS: Record<Page, ComponentType> = {
  overview: Overview,
  transactions: Transactions,
  accounts: Accounts,
  budgets: Budgets,
  cashflow: CashFlow,
  recurring: Recurring,
  subscriptions: Subscriptions,
  goals: Pending,
  debt: Pending,
  networth: Pending,
  investments: Pending,
  reports: Reports,
  dashboards: Dashboards,
  settings: Settings,
}
