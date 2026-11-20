import { useState } from 'react'

interface ReviewDocumentPreviewProps {
  sourceUrl?: string | null
  fileName: string
  pageNumbers: number[]
}

function documentFormat(fileName: string): 'pdf' | 'image' | 'unsupported' {
  if (/\.pdf$/i.test(fileName)) return 'pdf'
  if (/\.(png|jpe?g|webp)$/i.test(fileName)) return 'image'
  return 'unsupported'
}

function uniquePages(pageNumbers: number[]): number[] {
  return [...new Set(pageNumbers.filter((page) => Number.isInteger(page) && page > 0))].sort((a, b) => a - b)
}

export function ReviewDocumentPreview({ sourceUrl, fileName, pageNumbers }: ReviewDocumentPreviewProps) {
  const format = documentFormat(fileName)
  const pageKey = uniquePages(pageNumbers).join(',')
  const pages = pageKey ? pageKey.split(',').map(Number) : [1]
  const selectionKey = `${sourceUrl ?? ''}|${fileName}|${pageKey}`
  const [selection, setSelection] = useState<{ key: string; page: number } | null>(null)
  const selectedPage = selection?.key === selectionKey && pages.includes(selection.page)
    ? selection.page
    : pages[0]

  let previewUrl = ''
  if (sourceUrl && format === 'pdf') {
    try {
      const url = new URL(sourceUrl, 'https://fibra.invalid')
      url.hash = `page=${selectedPage}`
      previewUrl = url.toString()
    } catch {
      previewUrl = ''
    }
  }

  return (
    <section className="review-document-preview" aria-label="Prévia do documento">
      <div className="review-document-preview-header">
        <h3>Documento original</h3>
        {sourceUrl && <a href={sourceUrl} target="_blank" rel="noreferrer">Abrir documento em nova aba</a>}
      </div>
      {pages.length > 1 && <nav className="review-document-preview-pages" aria-label="Páginas do documento">
        {pages.map((page) => <button
          key={page}
          type="button"
          aria-label={`Mostrar página ${page}`}
          aria-pressed={selectedPage === page}
          onClick={() => setSelection({ key: selectionKey, page })}
        >Página {page}</button>)}
      </nav>}
      <div className="review-document-preview-stage">
        {!sourceUrl
          ? <div className="review-document-preview-empty"><strong>Prévia indisponível</strong>O arquivo original não está acessível nesta sessão. Atualize a página ou reimporte o documento para conferir a leitura.</div>
          : format === 'pdf'
            ? <iframe title={`Documento original — página ${selectedPage}`} src={previewUrl} />
            : format === 'image'
              ? <img src={sourceUrl} alt={`Documento original — página ${selectedPage}`} />
              : <div className="review-document-preview-empty"><strong>Formato sem prévia embutida</strong>Abra o arquivo original em outra aba para conferir todas as páginas.</div>}
      </div>
    </section>
  )
}
