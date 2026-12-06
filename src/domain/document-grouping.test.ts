import { describe, expect, it } from 'vitest'
import { groupDocumentPages } from './document-grouping'
import type { ExplicitReference, PageCandidate } from './types'

function reference(kind: ExplicitReference['kind'], value: string, overrides: Partial<ExplicitReference> = {}): ExplicitReference {
  return { kind, value, explicitlyLabelled: true, legible: true, uniqueOnPage: true, ...overrides }
}

function page(id: string, role: PageCandidate['role'], overrides: Partial<PageCandidate> = {}): PageCandidate {
  return { id, pageNumber: 1, role, ...overrides }
}

describe('groupDocumentPages', () => {
  it('links a boleto to exactly one title using an explicit document number', () => {
    const result = groupDocumentPages([
      page('title-a', 'financial_title', { documentNumber: reference('document_number', 'NF-001') }),
      page('slip-a', 'payment_slip', { linkedReference: reference('document_number', 'NF-001') }),
    ])

    expect(result.groups).toHaveLength(1)
    expect(result.groups[0].paymentSlipPages).toEqual(['slip-a'])
    expect(result.relations.find((relation) => relation.pageId === 'slip-a')).toMatchObject({
      status: 'linked',
      evidenceKind: 'document_number',
    })
  })

  it('attaches an explicitly referenced support page without creating a payable group', () => {
    const result = groupDocumentPages([
      page('title-a', 'financial_title', { orderReference: reference('order_reference', 'PO-100') }),
      page('support-a', 'support', { orderReference: reference('order_reference', 'PO-100') }),
    ])

    expect(result.groups).toHaveLength(1)
    expect(result.groups[0].supportPages).toEqual(['support-a'])
  })

  it('keeps continuation pages with the only financial title in the PDF', () => {
    const result = groupDocumentPages([
      page('title-a', 'financial_title', { documentNumber: reference('document_number', 'NF-001') }),
      page('continuation-a', 'continuation', { pageNumber: 2 }),
      page('continuation-b', 'continuation', { pageNumber: 3 }),
    ])
    expect(result.groups[0].continuationPages).toEqual(['continuation-a', 'continuation-b'])
    expect(result.relations.filter((relation) => relation.reason === 'single_invoice_continuation')).toHaveLength(2)
  })

  it('keeps continuation unresolved when the PDF contains multiple financial titles', () => {
    const result = groupDocumentPages([
      page('title-a', 'financial_title', { documentNumber: reference('document_number', 'NF-001') }),
      page('title-b', 'financial_title', { documentNumber: reference('document_number', 'NF-002') }),
      page('continuation-a', 'continuation', { pageNumber: 3 }),
    ])
    expect(result.groups.every((group) => group.continuationPages.length === 0)).toBe(true)
    expect(result.relations.find((relation) => relation.pageId === 'continuation-a')?.status).toBe('unresolved')
  })

  it('leaves repeated references unresolved instead of choosing a title', () => {
    const result = groupDocumentPages([
      page('title-a', 'financial_title', { documentNumber: reference('document_number', 'NF-001') }),
      page('title-b', 'financial_title', { documentNumber: reference('document_number', 'NF-001') }),
      page('slip-a', 'payment_slip', { linkedReference: reference('document_number', 'NF-001') }),
    ])

    expect(result.groups).toHaveLength(2)
    expect(result.unlinkedPaymentSlips).toEqual(['slip-a'])
    expect(result.relations.find((relation) => relation.pageId === 'slip-a')?.reason).toBe('ambiguous_reference')
  })

  it('does not link when two explicit references point to different titles', () => {
    const result = groupDocumentPages([
      page('title-a', 'financial_title', { documentNumber: reference('document_number', 'NF-001') }),
      page('title-b', 'financial_title', { orderReference: reference('order_reference', 'PED-002') }),
      page('slip', 'payment_slip', {
        linkedReference: reference('document_number', 'NF-001'),
        orderReference: reference('order_reference', 'PED-002'),
      }),
    ])
    expect(result.unlinkedPaymentSlips).toEqual(['slip'])
    expect(result.relations.find((relation) => relation.pageId === 'slip')?.reason).toBe('ambiguous_reference')
  })

  it('does not link by supplier, value, due date, or page proximity', () => {
    const result = groupDocumentPages([
      page('title-a', 'financial_title', {
        supplierFingerprint: 'synthetic-supplier', amountCents: 120000, dueDate: '2026-12-10',
      }),
      page('slip-a', 'payment_slip', {
        pageNumber: 2,
        supplierFingerprint: 'synthetic-supplier', amountCents: 120000, dueDate: '2026-12-10',
      }),
    ])

    expect(result.groups[0].paymentSlipPages).toEqual([])
    expect(result.unlinkedPaymentSlips).toEqual(['slip-a'])
  })

  it('keeps standalone slips and unknown pages in review without creating obligations', () => {
    const result = groupDocumentPages([
      page('slip-only', 'payment_slip'),
      page('support-only', 'support'),
      page('unknown-only', 'unknown'),
    ])

    expect(result.groups).toHaveLength(0)
    expect(result.unlinkedPaymentSlips).toEqual(['slip-only'])
    expect(result.unresolvedPages).toEqual(['slip-only', 'support-only', 'unknown-only'])
  })
})

