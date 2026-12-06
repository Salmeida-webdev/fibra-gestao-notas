import { describe, expect, it } from 'vitest'
import { LLAMA_EXTRACT_CONFIGURATION } from './llama-config'

describe('Llama extraction configuration', () => {
  it('uses the tested cost-effective extract tier with the lower-cost fast parse tier', () => {
    expect(LLAMA_EXTRACT_CONFIGURATION).toMatchObject({
      extraction_target: 'per_doc',
      tier: 'cost_effective',
      parse_tier: 'fast',
      version: '2.6',
    })
  })

  it('requires explicit document fields and describes how to handle missing totals', () => {
    const page = LLAMA_EXTRACT_CONFIGURATION.data_schema.properties.pages.items
    expect(page.required).toContain('total_amount')
    expect(page.properties.total_amount.description).toContain('never return zero to represent missing data')
    expect(page.properties.installment_number.description).toContain('optional')
  })

  it('instructs extraction to keep support amounts out of payable totals and links evidence-based', () => {
    expect(LLAMA_EXTRACT_CONFIGURATION.system_prompt).toMatch(/não confunda valores de itens, medições ou relatórios/i)
    expect(LLAMA_EXTRACT_CONFIGURATION.system_prompt).toContain('explícita, legível e única')
  })

  it('prioritizes the Fibra purchase order reference and rejects ambiguous customer or manufacturer PO numbers', () => {
    expect(LLAMA_EXTRACT_CONFIGURATION.data_schema.properties.pages.items.properties.order_number.description)
      .toMatch(/Pedido de Compra, PC Nº/i)
    expect(LLAMA_EXTRACT_CONFIGURATION.system_prompt).toMatch(/P\.O\. do fabricante/i)
    expect(LLAMA_EXTRACT_CONFIGURATION.system_prompt).toMatch(/retorne null/i)
  })
})
