import type { InstallmentRecord, ObligationRecord } from './types'

export interface DashboardMetrics {
  openCount: number
  openCents: number
  overdueCount: number
  overdueCents: number
  dueSoonCount: number
  dueSoonCents: number
  awaitingReviewCount: number
  receivedThisMonthCount: number
}

function dateOnly(value: string | null): string | null {
  if (!value) return null
  const match = value.match(/^\d{4}-\d{2}-\d{2}/)
  return match?.[0] ?? null
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number)
  const next = new Date(Date.UTC(year, month - 1, day + days))
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`
}

export function calculateDashboardMetrics(
  obligations: ObligationRecord[],
  options: { today: string; dueSoonDays: number; awaitingReviewCount: number },
): DashboardMetrics {
  const today = dateOnly(options.today) ?? options.today
  const dueSoonThrough = addDays(today, Math.max(0, options.dueSoonDays))
  const installments: InstallmentRecord[] = obligations.flatMap((obligation) => obligation.installments)
  const open = installments.filter((installment) => installment.status === 'open')
  const overdue = open.filter((installment) => {
    const dueDate = dateOnly(installment.dueDate)
    return dueDate !== null && dueDate < today
  })
  const dueSoon = open.filter((installment) => {
    const dueDate = dateOnly(installment.dueDate)
    return dueDate !== null && dueDate >= today && dueDate <= dueSoonThrough
  })
  const monthStart = `${today.slice(0, 7)}-01`
  const nextMonth = today.slice(0, 7) === '9999-12' ? '9999-12-31' : (() => {
    const [year, month] = today.slice(0, 7).split('-').map(Number)
    const next = new Date(Date.UTC(year, month, 1))
    return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`
  })()

  return {
    openCount: open.length,
    openCents: open.reduce((sum, item) => sum + item.amountCents, 0),
    overdueCount: overdue.length,
    overdueCents: overdue.reduce((sum, item) => sum + item.amountCents, 0),
    dueSoonCount: dueSoon.length,
    dueSoonCents: dueSoon.reduce((sum, item) => sum + item.amountCents, 0),
    awaitingReviewCount: Math.max(0, options.awaitingReviewCount),
    receivedThisMonthCount: obligations.filter((obligation) => {
      const createdAt = dateOnly(obligation.createdAt)
      return createdAt !== null && createdAt >= monthStart && createdAt < nextMonth
    }).length,
  }
}

