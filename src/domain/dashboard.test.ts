import { describe, expect, it } from 'vitest'
import { calculateDashboardMetrics } from './dashboard'
import type { ObligationRecord } from './types'

const obligations: ObligationRecord[] = [
  {
    id: 'o1', supplier: 'Fornecedor fictício', documentNumber: 'N-1', orderNumber: null,
    issueDate: '2026-11-01', createdAt: '2026-11-02T12:00:00Z',
    installments: [
      { id: '1', dueDate: '2026-11-14', amountCents: 10000, status: 'open', paidAt: null },
      { id: '2', dueDate: '2026-11-20', amountCents: 20000, status: 'open', paidAt: null },
      { id: '3', dueDate: '2026-11-18', amountCents: 30000, status: 'paid', paidAt: '2026-11-10' },
    ],
  },
  {
    id: 'o2', supplier: 'Outro fornecedor fictício', documentNumber: 'N-2', orderNumber: null,
    issueDate: '2026-10-29', createdAt: '2026-10-30T12:00:00Z',
    installments: [{ id: '1', dueDate: null, amountCents: 4000, status: 'open', paidAt: null }],
  },
]

describe('calculateDashboardMetrics', () => {
  it('counts open, overdue, upcoming, and received obligations by their correct dates', () => {
    expect(calculateDashboardMetrics(obligations, {
      today: '2026-11-15', dueSoonDays: 7, awaitingReviewCount: 2,
    })).toEqual({
      openCount: 3,
      openCents: 34000,
      overdueCount: 1,
      overdueCents: 10000,
      dueSoonCount: 1,
      dueSoonCents: 20000,
      awaitingReviewCount: 2,
      receivedThisMonthCount: 1,
    })
  })

  it('includes a payment due today in the soon bucket', () => {
    const result = calculateDashboardMetrics([{
      ...obligations[0],
      installments: [{ id: '1', dueDate: '2026-11-15', amountCents: 500, status: 'open', paidAt: null }],
    }], { today: '2026-11-15', dueSoonDays: 7, awaitingReviewCount: 0 })
    expect(result.dueSoonCount).toBe(1)
    expect(result.overdueCount).toBe(0)
  })
})

