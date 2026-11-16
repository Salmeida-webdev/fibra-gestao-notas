import { describe, expect, it } from 'vitest'
import { WORKSPACE_DOCUMENT_SELECT } from './workspace-repository'

describe('workspace document page relation', () => {
  it('selects pages through the tenant-scoped foreign key', () => {
    expect(WORKSPACE_DOCUMENT_SELECT).toContain(
      'document_pages!document_pages_document_id_organization_id_fkey(',
    )
  })
})
