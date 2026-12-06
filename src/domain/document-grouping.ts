import type {
  ExplicitReference,
  GroupingResult,
  ObligationGroup,
  PageCandidate,
  PageRelation,
  ReferenceKind,
} from './types'

const LINKABLE_KINDS: ReferenceKind[] = [
  'document_number',
  'order_reference',
  'service_period',
  'our_number',
  'payment_line',
]

function normalizeReference(value: string): string {
  return value.normalize('NFKC').toLocaleUpperCase('pt-BR').replace(/[^\p{L}\p{N}]/gu, '')
}

function isUsable(reference: ExplicitReference | undefined): reference is ExplicitReference {
  return Boolean(
    reference &&
      reference.value.trim() &&
      reference.explicitlyLabelled &&
      reference.legible &&
      reference.uniqueOnPage,
  )
}

function referenceFor(page: PageCandidate, kind: ReferenceKind): ExplicitReference | undefined {
  if (kind === 'document_number') return page.documentNumber
  if (kind === 'order_reference') return page.orderReference
  if (kind === 'service_period') return page.servicePeriod
  if (kind === 'our_number') return page.ourNumber
  return page.paymentLine
}

function referencesForRelation(page: PageCandidate): ExplicitReference[] {
  const candidates = [
    page.linkedReference,
    page.documentNumber,
    page.orderReference,
    page.servicePeriod,
    page.ourNumber,
    page.paymentLine,
  ]
  return candidates.filter(isUsable)
}

function matchUniqueGroup(
  page: PageCandidate,
  groups: ObligationGroup[],
  titles: Map<string, PageCandidate>,
): { groupId: string; evidenceKind: ReferenceKind } | { reason: 'none' | 'ambiguous' } {
  const references = referencesForRelation(page)
    .filter((reference) => LINKABLE_KINDS.includes(reference.kind))
    .sort((left, right) => {
      // Prefer a specifically labelled relation over a page's own identifier.
      if (left === page.linkedReference) return -1
      if (right === page.linkedReference) return 1
      return 0
    })

  const matchingGroups = new Map<string, ReferenceKind>()
  for (const reference of references) {
    const normalized = normalizeReference(reference.value)
    if (!normalized) continue
    const matchedGroups = groups.filter((group) =>
      group.titlePages.some((titlePageId) => {
        const title = titles.get(titlePageId)
        const titleReference = title && referenceFor(title, reference.kind)
        return isUsable(titleReference) && normalizeReference(titleReference.value) === normalized
      }),
    )
    if (matchedGroups.length > 1) return { reason: 'ambiguous' }
    if (matchedGroups.length === 1) matchingGroups.set(matchedGroups[0].id, reference.kind)
  }
  if (matchingGroups.size > 1) return { reason: 'ambiguous' }
  if (matchingGroups.size === 1) {
    const [groupId, evidenceKind] = matchingGroups.entries().next().value!
    return { groupId, evidenceKind }
  }
  return { reason: 'none' }
}

/**
 * Builds provisional obligation groups using only legible, unique, explicitly
 * labelled references. Unmatched slips and unknown/support pages remain in the
 * review queue; this function never infers a relation from supplier, amount,
 * due date, or page adjacency.
 */
export function groupDocumentPages(pages: PageCandidate[]): GroupingResult {
  const groups: ObligationGroup[] = pages
    .filter((page) => page.role === 'financial_title')
    .map((page) => ({
      id: `obligation:${page.id}`,
      titlePages: [page.id],
      paymentSlipPages: [],
      supportPages: [],
      continuationPages: [],
    }))

  const titles = new Map(
    pages.filter((page) => page.role === 'financial_title').map((page) => [page.id, page]),
  )
  const groupById = new Map(groups.map((group) => [group.id, group]))
  const relations: PageRelation[] = pages
    .filter((page) => page.role === 'financial_title')
    .map((page) => ({
      pageId: page.id,
      groupId: `obligation:${page.id}`,
      status: 'linked',
      reason: 'unique_explicit_reference',
      evidenceKind: isUsable(page.documentNumber) ? 'document_number' : null,
    }))
  const unlinkedPaymentSlips: string[] = []

  const relatedPages = pages.filter((page) =>
    ['payment_slip', 'continuation', 'support', 'unknown'].includes(page.role),
  )

  for (const page of relatedPages) {
    if (page.role === 'unknown') {
      relations.push({
        pageId: page.id,
        groupId: null,
        status: 'unresolved',
        reason: 'unknown_page',
        evidenceKind: null,
      })
      continue
    }

    const match = matchUniqueGroup(page, groups, titles)
    if ('groupId' in match) {
      const group = groupById.get(match.groupId)
      if (group) {
        if (page.role === 'payment_slip') group.paymentSlipPages.push(page.id)
        if (page.role === 'continuation') group.continuationPages.push(page.id)
        if (page.role === 'support') group.supportPages.push(page.id)
      }
      relations.push({
        pageId: page.id,
        groupId: match.groupId,
        status: 'linked',
        reason: 'unique_explicit_reference',
        evidenceKind: match.evidenceKind,
      })
      continue
    }

    // A continuation page can safely join a single financial title in the
    // same uploaded file. If there are multiple titles, require an explicit
    // reference so pages from different invoices are never mixed.
    if (page.role === 'continuation' && match.reason === 'none' && groups.length === 1) {
      const group = groups[0]
      group.continuationPages.push(page.id)
      relations.push({
        pageId: page.id,
        groupId: group.id,
        status: 'linked',
        reason: 'single_invoice_continuation',
        evidenceKind: null,
      })
      continue
    }

    if (page.role === 'payment_slip') unlinkedPaymentSlips.push(page.id)
    relations.push({
      pageId: page.id,
      groupId: null,
      status: 'unresolved',
      reason: match.reason === 'ambiguous' ? 'ambiguous_reference' :
        page.role === 'support' ? 'support_page' : 'no_matching_reference',
      evidenceKind: null,
    })
  }

  return {
    groups,
    relations,
    unlinkedPaymentSlips,
    unresolvedPages: relations.filter((relation) => relation.status === 'unresolved').map((relation) => relation.pageId),
  }
}

