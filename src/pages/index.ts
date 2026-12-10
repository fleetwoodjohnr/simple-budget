import type { ComponentType } from 'react'
import type { Page } from '../app/store'
import { Dashboards, Overview } from './Dashboards'
import { Reports } from './Reports'
import { Recurring, Subscriptions } from './Recurring'
import { CashFlow } from './CashFlow'
import { Goals } from './Goals'
import { Debt } from './Debt'
import { Investments, NetWorth } from './Wealth'
import { Accounts } from './Accounts'
import { Settings } from './Settings'
import { Transactions } from './Transactions'
import { Budgets } from './Budgets'

export const PAGE_VIEWS: Record<Page, ComponentType> = {
  overview: Overview,
  transactions: Transactions,
  accounts: Accounts,
  budgets: Budgets,
  cashflow: CashFlow,
  recurring: Recurring,
  subscriptions: Subscriptions,
  goals: Goals,
  debt: Debt,
  networth: NetWorth,
  investments: Investments,
  reports: Reports,
  dashboards: Dashboards,
  settings: Settings,
}
