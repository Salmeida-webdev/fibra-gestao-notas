import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ReviewDocumentPreview } from './ReviewDocumentPreview'

describe('review document preview', () => {
  it('opens the source PDF at the selected page and lets the reviewer switch pages', async () => {
    const user = userEvent.setup()
    render(<ReviewDocumentPreview
      sourceUrl="https://storage.example.test/synthetic.pdf?token=synthetic"
      fileName="documento-sintetico.pdf"
      pageNumbers={[2, 3]}
    />)

    expect(screen.getByRole('region', { name: 'Prévia do documento' })).toBeDefined()
    expect((screen.getByTitle('Documento original — página 2') as HTMLIFrameElement).src).toContain('#page=2')
    await user.click(screen.getByRole('button', { name: 'Mostrar página 3' }))
    expect((screen.getByTitle('Documento original — página 3') as HTMLIFrameElement).src).toContain('#page=3')
    expect(screen.getByRole('button', { name: 'Mostrar página 3' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('explains when the source file is unavailable without rendering a blank panel', () => {
    render(<ReviewDocumentPreview fileName="documento-sintetico.pdf" pageNumbers={[1]} />)
    expect(screen.getByText('Prévia indisponível')).toBeDefined()
    expect(screen.queryByTitle(/Documento original/)).toBeNull()
  })

  it('resets the page selection when the reviewer switches to another document', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<ReviewDocumentPreview
      sourceUrl="https://storage.example.test/first.pdf"
      fileName="primeiro-sintetico.pdf"
      pageNumbers={[2, 3]}
    />)
    await user.click(screen.getByRole('button', { name: 'Mostrar página 3' }))
    expect((screen.getByTitle('Documento original — página 3') as HTMLIFrameElement).src).toContain('#page=3')

    rerender(<ReviewDocumentPreview
      sourceUrl="https://storage.example.test/second.pdf"
      fileName="segundo-sintetico.pdf"
      pageNumbers={[5, 6]}
    />)
    expect((screen.getByTitle('Documento original — página 5') as HTMLIFrameElement).src).toContain('#page=5')
    expect(screen.getByRole('button', { name: 'Mostrar página 5' }).getAttribute('aria-pressed')).toBe('true')
  })
})
