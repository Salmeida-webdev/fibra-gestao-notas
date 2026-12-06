/**
 * Supabase Storage object keys must use a restricted, ASCII-safe character set.
 * Keep the original filename in the database/UI; only sanitize the key segment.
 */
export function safeStorageFileName(name: string, fallback = 'arquivo.pdf'): string {
  const normalized = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  const safe = normalized
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '')
    .slice(-180)

  return safe || fallback
}
