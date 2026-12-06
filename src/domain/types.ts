export type DocumentKind =
  | 'nfe'
  | 'nfse'
  | 'cte'
  | 'invoice'
  | 'payment_slip'
  | 'unknown'

export type PageRole =
  | 'financial_title'
  | 'payment_slip'
  | 'continuation'
  | 'support'
  | 'unknown'

export type ReferenceKind =
  | 'document_number'
  | 'order_reference'
  | 'service_period'
  | 'our_number'
  | 'payment_line'

export interface ExplicitReference {
  kind: ReferenceKind
  value: string
  explicitlyLabelled: boolean
  legible: boolean
  uniqueOnPage: boolean
}

export interface PageCandidate {
  id: string
  pageNumber: number
  role: PageRole
  documentNumber?: ExplicitReference
  linkedReference?: ExplicitReference
  orderReference?: ExplicitReference
  servicePeriod?: ExplicitReference
  ourNumber?: ExplicitReference
  paymentLine?: ExplicitReference
  // Deliberately ignored for linking. Kept here so tests can prove that
  // supplier, amount, due date, and page proximity never establish a relation.
  supplierFingerprint?: string
  amountCents?: number
  dueDate?: string
}

export type RelationStatus = 'linked' | 'unresolved' | 'not_applicable'
export type RelationReason =
  | 'unique_explicit_reference'
  | 'single_invoice_continuation'
  | 'no_matching_reference'
  | 'ambiguous_reference'
  | 'support_page'
  | 'unknown_page'

export interface PageRelation {
  pageId: string
  groupId: string | null
  status: RelationStatus
  reason: RelationReason
  evidenceKind: ReferenceKind | null
}

export interface ObligationGroup {
  id: string
  titlePages: string[]
  paymentSlipPages: string[]
  supportPages: string[]
  continuationPages: string[]
}

export interface GroupingResult {
  groups: ObligationGroup[]
  relations: PageRelation[]
  unlinkedPaymentSlips: string[]
  unresolvedPages: string[]
}

export type FieldState = 'present' | 'not_detected' | 'ambiguous' | 'not_in_document'

export interface ExtractedField<T> {
  value: T | null
  state: FieldState
  confidence: number | null
  pageNumber: number | null
  source: 'xml' | 'pdf_text' | 'ocr' | 'manual' | null
}

export interface XmlInvoiceExtraction {
  documentKind: DocumentKind
  supplier: ExtractedField<string>
  documentNumber: ExtractedField<string>
  orderNumber: ExtractedField<string>
  issueDate: ExtractedField<string>
  dueDate: ExtractedField<string>
  totalCents: ExtractedField<number>
  installments: Array<{
    installmentNumber: string | null
    dueDate: string | null
    amountCents: number | null
  }>
  warnings: string[]
}

export interface ReviewDraft {
  id: string
  fileName: string
  kindLabel: string
  issue: string
  supplier: string | null
  documentNumber: string | null
  orderNumber: string | null
  issueDate: string | null
  dueDate: string | null
  amountCents: number | null
  confidence: number | null
  warnings: string[]
  source: 'xml' | 'pdf_text' | 'ocr' | 'manual' | 'demo'
  documentId?: string
  candidateIndex?: number
  workUnitId?: string | null
  purchaseOrderId?: string | null
  billingType?: 'fibra' | 'direct' | null
  sourceUrl?: string | null
  sourcePages?: Array<{
    pageNumber: number
    role: string
    relationKind: string
    evidenceKind: string | null
    evidenceUnique: boolean
  }>
  installments: Array<{
    installmentNumber: string | null
    dueDate: string | null
    amountCents: number | null
  }>
}

export interface ReviewedFieldValues {
  supplier: string
  documentNumber: string
  orderNumber: string
  issueDate: string
  installments: ReviewedInstallmentValues[]
}

export interface ReviewedInstallmentValues {
  installmentNumber: string
  dueDate: string
  amount: string
}

export type InstallmentStatus = 'open' | 'paid' | 'cancelled'

export interface InstallmentRecord {
  id: string
  dueDate: string | null
  amountCents: number
  status: InstallmentStatus
  paidAt: string | null
}

export interface ObligationRecord {
  id: string
  supplier: string
  documentNumber: string | null
  orderNumber: string | null
  issueDate: string | null
  createdAt: string
  billingType?: 'fibra' | 'direct' | null
  installments: InstallmentRecord[]
}


