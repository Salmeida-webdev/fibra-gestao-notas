const nullableString = (description: string) => ({
  anyOf: [{ type: 'string' }, { type: 'null' }],
  description,
})

const refSchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['document_number', 'order_reference', 'service_period', 'our_number', 'payment_line'] },
    value: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    explicitly_labelled: { type: 'boolean' },
    legible: { type: 'boolean' },
    unique_on_page: { type: 'boolean' },
  },
  required: ['kind', 'value', 'explicitly_labelled', 'legible', 'unique_on_page'],
}
const nullableRef = { anyOf: [refSchema, { type: 'null' }] }

export const LLAMA_EXTRACT_CONFIGURATION = {
  data_schema: {
    type: 'object',
    properties: {
      pages: {
        type: 'array',
        description: 'One record per page. Keep support and measurement pages separate from payable titles.',
        items: {
          type: 'object',
          properties: {
            page_number: { type: 'integer', description: 'One-based original PDF page number.' },
            role: {
              type: 'string',
              enum: ['financial_title', 'payment_slip', 'continuation', 'support', 'unknown'],
              description: 'Use support for measurement reports, statements and attachments without a payable charge.',
            },
            document_kind: {
              type: 'string',
              enum: ['nfe', 'nfse', 'cte', 'invoice', 'payment_slip', 'unknown'],
              description: 'Classify only from visible document headings and layout.',
            },
            supplier: nullableString('Issuer, service provider, supplier or named payee, only when visible.'),
            document_number: nullableString('Visible invoice, fiscal document or title number. Keep null if absent or illegible.'),
            order_number: nullableString('Número do pedido de compra da Fibra que aparece na nota. Aceite rótulos claros como Pedido Fibra, Pedido de Compra, PC Nº e Ordem de Compra. Não confunda com número da nota, pedido de venda/cliente, P.O. do fabricante (por exemplo HITACHI) ou código de item. Se houver mais de uma referência e não ficar claro qual pertence ao pedido da obra, retorne null.'),
            issue_date: nullableString('Visible issue/emission date only, formatted YYYY-MM-DD when unambiguous.'),
            due_date: nullableString('Visible payment due date only. Do not substitute service or measurement dates.'),
            total_amount: nullableString(
              'For a financial title, extract its printed total (for example total da nota, total dos serviços, valor líquido, total da fatura). For a boleto, extract its printed payable/document amount. Never use a line-item, unit, measurement or report amount as a payable total. If absent or unreadable, return null; never return zero to represent missing data.',
            ),
            installment_number: nullableString('Visible installment identifier if present. It is optional; do not create one.'),
            installments: {
              type: 'array',
              description: 'Only installments explicitly printed on this page; use an empty array when none are shown.',
              items: {
                type: 'object',
                properties: {
                  installment_number: nullableString('Visible installment identifier; leave null when absent.'),
                  due_date: nullableString('Visible due date for this installment, YYYY-MM-DD when unambiguous.'),
                  amount: nullableString('Visible payable amount for this installment; leave null when absent.'),
                },
                required: ['installment_number', 'due_date', 'amount'],
              },
            },
            document_number_evidence: nullableRef,
            linked_reference: nullableRef,
            order_reference: nullableRef,
            service_period: nullableRef,
            our_number: nullableRef,
            payment_line: nullableRef,
          },
          required: [
            'page_number', 'role', 'document_kind', 'supplier', 'document_number',
            'order_number', 'issue_date', 'due_date', 'total_amount', 'installment_number',
            'installments', 'document_number_evidence', 'linked_reference',
            'order_reference', 'service_period', 'our_number', 'payment_line',
          ],
        },
      },
    },
    required: ['pages'],
  },
  extraction_target: 'per_doc',
  tier: 'cost_effective',
  parse_tier: 'fast',
  version: '2.6',
  cite_sources: false,
  confidence_scores: false,
  system_prompt: 'Leia cada página de documentos financeiros brasileiros separadamente. Registre somente campos visíveis. Para order_number, priorize o pedido de compra da obra identificado como Pedido Fibra, Pedido de Compra, PC Nº ou Ordem de Compra quando a posição e o rótulo indicarem claramente o pedido usado pela Fibra. Não confunda esse número com o número da nota, número de cliente, pedido de venda do fornecedor, pedido do cliente, código de produto ou P.O. do fabricante/contratante (por exemplo HITACHI); se não for possível distinguir com segurança, retorne null. Preserve o número exatamente como impresso. Para NF-e, NFS-e, CT-e e faturas, extraia o total impresso do próprio título; para boleto, use o valor cobrado/documental impresso. Não confunda valores de itens, medições ou relatórios com valor a pagar. Quando o total ou vencimento não estiver visível e legível, retorne null, nunca zero. A identificação da parcela é opcional: não invente números. Classifique boletins, extratos e relatórios de medição como support e não como cobrança. Vincule páginas somente quando uma referência explícita, legível e única coincidir; não use proximidade, fornecedor, CNPJ, valor ou vencimento isolados. Não invente relações, campos ou parcelas. Datas devem ser YYYY-MM-DD quando inequívocas. Retorne somente os campos do esquema, sem texto OCR corrido.',
} as const
