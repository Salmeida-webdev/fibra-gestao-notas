import { describe, expect, it } from 'vitest'
import { safeStorageFileName } from './storage-key'

describe('safeStorageFileName', () => {
  it('transliterates Portuguese accents and removes unsupported punctuation', () => {
    const result = safeStorageFileName('P-0054-26 - AÇO FER(1).pdf')

    expect(result).toBe('P-0054-26_-_ACO_FER_1_.pdf')
    expect(result).toMatch(/^[A-Za-z0-9._-]+$/)
  })

  it('keeps the file extension and limits the final path segment', () => {
    const result = safeStorageFileName(`${'á'.repeat(200)}.pdf`)

    expect(result.endsWith('.pdf')).toBe(true)
    expect(result.length).toBeLessThanOrEqual(180)
    expect(result).toMatch(/^[A-Za-z0-9._-]+$/)
  })

  it('uses a fallback when the original name contains no usable characters', () => {
    expect(safeStorageFileName('🌟📄')).toBe('arquivo.pdf')
  })
})
