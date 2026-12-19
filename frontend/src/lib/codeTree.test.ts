import { describe, expect, it } from 'vitest'
import { buildTree, filterFiles, isPreviewable } from './codeTree'

describe('codeTree', () => {
  it('builds a sorted nested tree', () => {
    expect(buildTree(['src/b.ts', 'src/a.ts', 'README.md'])).toEqual([
      {
        name: 'src',
        path: 'src',
        type: 'dir',
        children: [
          { name: 'a.ts', path: 'src/a.ts', type: 'file', children: [] },
          { name: 'b.ts', path: 'src/b.ts', type: 'file', children: [] },
        ],
      },
      { name: 'README.md', path: 'README.md', type: 'file', children: [] },
    ])
  })

  it('handles spaces and non-ASCII names', () => {
    const tree = buildTree(['dir with space/café.ts'])
    expect(tree[0].name).toBe('dir with space')
    expect(tree[0].children[0].path).toBe('dir with space/café.ts')
  })

  it('filters case-insensitively and hides env files', () => {
    expect(filterFiles(['SRC/App.tsx', '.env', '.env.local', 'docs/a.md'], 'app')).toEqual([
      'SRC/App.tsx',
    ])
    expect(filterFiles(['.env', '.env.local', 'a.ts'], '')).toEqual(['a.ts'])
    expect(filterFiles(['dir with space/café.ts'], 'CAFÉ')).toEqual([
      'dir with space/café.ts',
    ])
  })

  it('marks only non-env files previewable', () => {
    expect(isPreviewable('.env')).toBe(false)
    expect(isPreviewable('.env.local')).toBe(false)
    expect(isPreviewable('.gitignore')).toBe(true)
  })
})
