import { beforeEach, describe, expect, it } from 'vitest'
import {
  bufferFromServer,
  bufferKey,
  clearBuffers,
  detectEol,
  dirtyPaths,
  dropBuffer,
  dropThreadBuffers,
  hasDirtyBuffers,
  isDirty,
  readBuffer,
  savePayload,
  writeBuffer,
} from './editBuffers'

describe('detectEol', () => {
  it('tells LF from CRLF and reports content without a newline as LF', () => {
    expect(detectEol('a\nb\n')).toBe('lf')
    expect(detectEol('a\r\nb\r\n')).toBe('crlf')
    expect(detectEol('a\r\nb\nc\r\n')).toBe('mixed')
    expect(detectEol('a')).toBe('lf')
    expect(detectEol('')).toBe('lf')
  })

  it('does not mistake a lone carriage return for an ending', () => {
    expect(detectEol('a\rb\n')).toBe('lf')
  })
})

describe('bufferFromServer', () => {
  it('stores LF text and remembers the final newline', () => {
    const withNewline = bufferFromServer('a\nb\n', 'r1')
    expect(withNewline.text).toBe('a\nb')
    expect(withNewline.savedText).toBe('a\nb')
    expect(withNewline.finalNewline).toBe(true)
    expect(withNewline.eol).toBe('lf')
    expect(withNewline.revision).toBe('r1')

    const withoutNewline = bufferFromServer('a\nb', 'r2')
    expect(withoutNewline.text).toBe('a\nb')
    expect(withoutNewline.finalNewline).toBe(false)
  })

  it('normalises CRLF to LF but keeps a lone carriage return as content', () => {
    const crlf = bufferFromServer('a\r\nb\r\n', null)
    expect(crlf.text).toBe('a\nb')
    expect(crlf.finalNewline).toBe(true)
    expect(crlf.eol).toBe('crlf')
    expect(crlf.revision).toBeNull()
    expect(crlf.text).not.toContain('\r')

    const lone = bufferFromServer('a\rb\n', null)
    expect(lone.text).toBe('a\rb')
  })

  it('strips exactly one trailing newline', () => {
    const buffer = bufferFromServer('a\n\n', null)
    expect(buffer.text).toBe('a\n')
    expect(buffer.finalNewline).toBe(true)
  })

  it('starts clean', () => {
    expect(isDirty(bufferFromServer('a\n', 'r'))).toBe(false)
  })
})

describe('round trip', () => {
  it('keeps LF and CRLF files byte-identical when they are not retyped', () => {
    for (const content of ['a\nb\n', 'a\nb', 'a\r\nb\r\n']) {
      expect(savePayload(bufferFromServer(content, 'r'))).toBe(content)
    }
  })

  it('round-trips an empty file and a single newline', () => {
    expect(savePayload(bufferFromServer('', null))).toBe('')
    expect(savePayload(bufferFromServer('\n', null))).toBe('\n')
  })
})

describe('savePayload', () => {
  it('keeps CRLF endings and adds no newline when one character is typed', () => {
    const buffer = bufferFromServer('a\r\nb\r\n', 'r')
    expect(savePayload({ ...buffer, text: `${buffer.text}x` })).toBe('a\r\nbx\r\n')

    const noTrailingNewline = bufferFromServer('a\r\nb', 'r')
    expect(savePayload({ ...noTrailingNewline, text: `${noTrailingNewline.text}x` })).toBe(
      'a\r\nbx',
    )
  })

  it('reports mixed endings and saves with the dominant one', () => {
    const mixed = bufferFromServer('a\r\nb\nc\r\n', 'r')
    expect(mixed.eol).toBe('mixed')
    expect(mixed.text).toBe('a\nb\nc')
    expect(savePayload(mixed)).toBe('a\r\nb\r\nc\r\n')
  })

  it('resolves a tie between mixed endings to LF', () => {
    const tie = bufferFromServer('a\r\nb\n', 'r')
    expect(tie.eol).toBe('mixed')
    expect(savePayload(tie)).toBe('a\nb\n')
  })
})

describe('isDirty', () => {
  it('treats a text edit as dirty and an identical edit as clean', () => {
    const buffer = bufferFromServer('a\nb\n', 'r')
    expect(isDirty(buffer)).toBe(false)
    expect(isDirty({ ...buffer, text: 'a\nbc' })).toBe(true)
    expect(isDirty({ ...buffer, text: buffer.savedText })).toBe(false)
    expect(isDirty(undefined)).toBe(false)
  })
})

describe('buffer store', () => {
  beforeEach(() => {
    clearBuffers()
  })

  it('keys by thread and path', () => {
    expect(bufferKey(1, 'a.py')).not.toBe(bufferKey(2, 'a.py'))
    expect(bufferKey(1, 'a.py')).not.toBe(bufferKey(1, 'b.py'))
  })

  it('keeps two threads apart for the same relative path', () => {
    const first = bufferFromServer('one\n', 'r1')
    writeBuffer(1, 'a.py', first)
    expect(readBuffer(1, 'a.py')).toEqual(first)
    expect(readBuffer(2, 'a.py')).toBeUndefined()

    writeBuffer(2, 'a.py', bufferFromServer('two\n', 'r2'))
    expect(readBuffer(1, 'a.py')?.text).toBe('one')
    expect(readBuffer(2, 'a.py')?.text).toBe('two')
  })

  it('drops one buffer without touching its neighbours', () => {
    writeBuffer(1, 'a.py', bufferFromServer('a\n', 'r'))
    writeBuffer(1, 'b.py', bufferFromServer('b\n', 'r'))
    dropBuffer(1, 'a.py')
    expect(readBuffer(1, 'a.py')).toBeUndefined()
    expect(readBuffer(1, 'b.py')?.text).toBe('b')
  })

  it('lists only dirty paths for one thread', () => {
    const clean = bufferFromServer('clean\n', 'r')
    const dirty = bufferFromServer('dirty\n', 'r')
    writeBuffer(1, 'clean.py', clean)
    writeBuffer(1, 'dirty.py', { ...dirty, text: 'dirty!' })
    writeBuffer(2, 'elsewhere.py', { ...clean, text: 'edited' })

    expect(dirtyPaths(1)).toEqual(['dirty.py'])
    expect(dirtyPaths(2)).toEqual(['elsewhere.py'])
    expect(dirtyPaths(3)).toEqual([])
  })

  it('clears every buffer', () => {
    writeBuffer(1, 'a.py', bufferFromServer('a\n', 'r'))
    writeBuffer(2, 'b.py', bufferFromServer('b\n', 'r'))
    clearBuffers()
    expect(readBuffer(1, 'a.py')).toBeUndefined()
    expect(readBuffer(2, 'b.py')).toBeUndefined()
  })
})

describe('dropThreadBuffers', () => {
  beforeEach(() => {
    clearBuffers()
  })

  it('drops every path of one thread and leaves the other thread alone', () => {
    writeBuffer(1, 'a.py', bufferFromServer('one-a\n', 'r'))
    writeBuffer(1, 'b.py', bufferFromServer('one-b\n', 'r'))
    writeBuffer(2, 'a.py', bufferFromServer('two-a\n', 'r'))

    dropThreadBuffers(1)

    expect(readBuffer(1, 'a.py')).toBeUndefined()
    expect(readBuffer(1, 'b.py')).toBeUndefined()
    expect(readBuffer(2, 'a.py')?.text).toBe('two-a')
  })

  it('turns hasDirtyBuffers false only when no other thread is dirty', () => {
    writeBuffer(1, 'a.py', {
      ...bufferFromServer('one\n', 'r'),
      text: 'one!',
    })
    writeBuffer(2, 'b.py', {
      ...bufferFromServer('two\n', 'r'),
      text: 'two!',
    })

    dropThreadBuffers(1)
    expect(hasDirtyBuffers()).toBe(true)

    dropThreadBuffers(2)
    expect(hasDirtyBuffers()).toBe(false)
  })

  it('cannot clip a thread whose id starts with the deleted id', () => {
    writeBuffer(1, 'a.py', bufferFromServer('short\n', 'r'))
    writeBuffer(12, 'a.py', bufferFromServer('long\n', 'r'))

    dropThreadBuffers(1)
    expect(readBuffer(1, 'a.py')).toBeUndefined()
    expect(readBuffer(12, 'a.py')?.text).toBe('long')

    writeBuffer(1, 'b.py', bufferFromServer('short again\n', 'r'))
    dropThreadBuffers(12)
    expect(readBuffer(12, 'a.py')).toBeUndefined()
    expect(readBuffer(1, 'b.py')?.text).toBe('short again')
  })
})

describe('hasDirtyBuffers', () => {
  beforeEach(() => {
    clearBuffers()
  })

  it('is false with no buffers and with only clean ones', () => {
    expect(hasDirtyBuffers()).toBe(false)

    writeBuffer(1, 'a.py', bufferFromServer('a\n', 'r'))
    writeBuffer(2, 'b.py', bufferFromServer('b\n', 'r'))
    expect(hasDirtyBuffers()).toBe(false)
  })

  it('is true when one buffer is dirty', () => {
    const buffer = bufferFromServer('a\n', 'r')
    writeBuffer(1, 'a.py', buffer)
    writeBuffer(1, 'b.py', { ...buffer, text: 'edited' })
    expect(hasDirtyBuffers()).toBe(true)
  })

  it('sees a dirty buffer that belongs to another thread', () => {
    writeBuffer(1, 'a.py', bufferFromServer('a\n', 'r'))
    writeBuffer(2, 'b.py', { ...bufferFromServer('b\n', 'r'), text: 'edited' })
    expect(hasDirtyBuffers()).toBe(true)
  })

  it('forgets a dropped or cleared buffer', () => {
    const buffer = bufferFromServer('a\n', 'r')
    writeBuffer(1, 'a.py', { ...buffer, text: 'edited' })
    dropBuffer(1, 'a.py')
    expect(hasDirtyBuffers()).toBe(false)

    writeBuffer(2, 'b.py', { ...buffer, text: 'edited' })
    clearBuffers()
    expect(hasDirtyBuffers()).toBe(false)
  })
})
