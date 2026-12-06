import { describe, expect, it } from 'vitest'
import { parsePurchaseOrderText } from './order-pdf-reader'

describe('purchase order PDF reader', () => {
  it('reads Fibra orders and separates the order value from invoice reading', () => {
    const parsed = parsePurchaseOrderText('PC Nº 054-26 DATA 11/03/2026 Valor Total => 5.524,75 Razão Social: AÇO-FER COMERCIO DE PRODUTOS SIDERURGICOS LTDA Nome Fantasia: AÇO-FER Faturamento: FIBRA ENGENHARIA DE INSTALAÇÕES LTDA CNPJ: 08.588.859/0001-75')
    expect(parsed).toMatchObject({ orderNumber: '054-26', supplierName: 'AÇO-FER COMERCIO DE PRODUTOS SIDERURGICOS LTDA', billingType: 'fibra', amountCents: 552475, source: 'pdf_text' })
  })

  it('classifies a non-Fibra billing recipient as Direct but leaves missing evidence for review', () => {
    expect(parsePurchaseOrderText('PC Nº 006-26 Razão Social: INDUSCABOS COND. ELETRICOS LTDA Nome Fantasia: INDUSCABOS Faturamento: HITACHI ENERGY BRASIL LTDA CNPJ: 61.074.829/0011-03').billingType).toBe('direct')
    expect(parsePurchaseOrderText('PC Nº 7 Razão Social: Fornecedor LTDA Nome Fantasia: Fornecedor').warnings).toContain('BILLING_TYPE_REQUIRES_REVIEW')
  })

  it('does not treat an unrecognized amount as a valid order amount', () => {
    expect(parsePurchaseOrderText('PC Nº 99-26').amountCents).toBeNull()
  })

  it('reads a labeled order description when the PDF exposes one', () => {
    expect(parsePurchaseOrderText('PC Nº 42-26 Descrição do pedido: Fornecimento de cabos Valor Total: R$ 1.250,00').description).toBe('Fornecimento de cabos')
  })

  it('joins a supplier name wrapped across the Razão Social row and reads the final order total', () => {
    const parsed = parsePurchaseOrderText([
      'CNPJ: 03.240.029/0001-39 PC Nº 054-26 DATA: 11/03/2026',
      'AÇO-FER COMERCIO DE PRODUTOS',
      'Razão Social: SIDERURGICOS LTDA',
      'AÇO-FER COMERCIO DE PRODUTOS',
      'Nome Fantasia: SIDERURGICOS LTDA',
      'Faturamento: FIBRA ENGENHARIA DE INSTALAÇÕES LTDA CNPJ: 08.588.859/0001-75',
      'TOTAL GERAL 5.524,75 MATERIAL',
    ].join('\n'))
    expect(parsed).toMatchObject({
      supplierName: 'AÇO-FER COMERCIO DE PRODUTOS SIDERURGICOS LTDA',
      billingType: 'fibra',
      amountCents: 552475,
    })
  })
})
