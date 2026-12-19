import { describe, expect, it } from 'vitest'
import { filePathFromToolCall } from './toolCallFiles'

const call = (name: string, input: unknown) => ({ id: '1', name, status: 'success' as const, input })

describe('filePathFromToolCall', () => {
  it('reads object paths', () => {
    expect(filePathFromToolCall(call('read', { path: 'src/a.ts' }))).toBe('src/a.ts')
    expect(filePathFromToolCall(call('edit', { filePath: 'src/b.ts' }))).toBe('src/b.ts')
  })

  it('reads string paths for file tools', () => {
    expect(filePathFromToolCall(call('read', 'src/c.ts'))).toBe('src/c.ts')
  })

  it('ignores commands and absolute paths', () => {
    expect(filePathFromToolCall(call('bash', { command: 'ls' }))).toBeNull()
    expect(filePathFromToolCall(call('read', { path: '/etc/passwd' }))).toBeNull()
  })

  it('maps absolute paths inside the workspace to relative paths', () => {
    expect(filePathFromToolCall(call('edit', { path: '/repo/src/b.ts' }), '/repo')).toBe(
      'src/b.ts',
    )
    expect(
      filePathFromToolCall(call('read', { path: '/repo/src/a.ts', offset: 10 }), '/repo/'),
    ).toBe('src/a.ts')
    expect(filePathFromToolCall(call('write', { path: '/repo/dir with space/café.ts' }), '/repo')).toBe(
      'dir with space/café.ts',
    )
  })

  it('rejects absolute paths outside the workspace', () => {
    expect(filePathFromToolCall(call('read', { path: '/repo2/src/a.ts' }), '/repo')).toBeNull()
    expect(filePathFromToolCall(call('read', { path: '/etc/passwd' }), '/repo')).toBeNull()
    expect(filePathFromToolCall(call('read', { path: '/repo' }), '/repo')).toBeNull()
  })

  it('rejects traversal and directory paths', () => {
    expect(filePathFromToolCall(call('read', { path: '../secret' }))).toBeNull()
    expect(filePathFromToolCall(call('read', { path: 'src/../secret' }))).toBeNull()
    expect(filePathFromToolCall(call('read', { path: '/repo/src/../secret' }), '/repo')).toBeNull()
    expect(filePathFromToolCall(call('read', { path: 'src/' }))).toBeNull()
  })

  it('ignores paths on tools that are not file tools', () => {
    expect(
      filePathFromToolCall(call('grep', { pattern: 'x', path: '/repo/src' }), '/repo'),
    ).toBeNull()
    expect(filePathFromToolCall(call('glob', { pattern: '**/*.ts' }))).toBeNull()
  })
})
