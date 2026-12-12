import { beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadText, extensionFor } from './codeDownload'

describe('codeDownload', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('maps languages to file extensions', () => {
    expect(extensionFor('python')).toBe('py')
    expect(extensionFor('ts')).toBe('ts')
    expect(extensionFor('markdown')).toBe('md')
    expect(extensionFor('weird')).toBe('txt')
    expect(extensionFor(null)).toBe('txt')
  })

  it('downloads through a temporary anchor and revokes the url', () => {
    const create = vi.fn(() => 'blob:test')
    const revoke = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke })
    let downloaded = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        downloaded = this.download
      },
    )

    downloadText('print("hi")', 'snippet.py')

    expect(create).toHaveBeenCalledOnce()
    expect(downloaded).toBe('snippet.py')
    expect(revoke).toHaveBeenCalledWith('blob:test')
    expect(document.querySelector('a[download]')).toBeNull()
  })
})
