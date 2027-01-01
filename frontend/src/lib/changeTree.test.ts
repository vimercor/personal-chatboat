import { describe, expect, it } from 'vitest'
import { buildChangeTree } from './changeTree'

interface Entry {
  path: string
  status: 'M' | 'A' | 'D'
  additions?: number
  deletions?: number
}

describe('buildChangeTree', () => {
  it('returns an empty forest for no entries', () => {
    expect(buildChangeTree([])).toEqual([])
  })

  it('groups nested paths into folder nodes and file leaves', () => {
    const entries: Entry[] = [
      { path: 'src/components/B.tsx', status: 'M' },
      { path: 'README.md', status: 'A' },
      { path: 'src/api/a.ts', status: 'M' },
      { path: 'assets/logo.png', status: 'A' },
    ]
    const tree = buildChangeTree(entries)
    // Folders first then files, each alphabetically.
    expect(tree.map((node) => `${node.kind}:${node.name}`)).toEqual([
      'folder:assets',
      'folder:src',
      'file:README.md',
    ])
    expect(tree[0]).toMatchObject({
      kind: 'folder',
      name: 'assets',
      path: 'assets',
    })
    expect(tree[1]).toMatchObject({
      kind: 'folder',
      name: 'src',
      path: 'src',
    })
    const src = tree[1]
    expect(src.kind).toBe('folder')
    if (src.kind !== 'folder') throw new Error('expected folder')
    expect(src.children.map((node) => `${node.kind}:${node.name}`)).toEqual([
      'folder:api',
      'folder:components',
    ])
    const api = src.children[0]
    expect(api.kind).toBe('folder')
    if (api.kind !== 'folder') throw new Error('expected folder')
    expect(api.path).toBe('src/api')
    expect(api.children).toEqual([
      {
        kind: 'file',
        name: 'a.ts',
        path: 'src/api/a.ts',
        entry: { path: 'src/api/a.ts', status: 'M' },
      },
    ])
    expect(tree[2]).toMatchObject({
      kind: 'file',
      name: 'README.md',
      path: 'README.md',
    })
  })

  it('supports arbitrary nesting and keeps entry payloads on leaves', () => {
    const entry = {
      path: 'a/b/c/d/deep.ts',
      status: 'M' as const,
      additions: 4,
      deletions: 2,
    }
    const tree = buildChangeTree([entry])
    expect(tree).toEqual([
      {
        kind: 'folder',
        name: 'a',
        path: 'a',
        children: [
          {
            kind: 'folder',
            name: 'b',
            path: 'a/b',
            children: [
              {
                kind: 'folder',
                name: 'c',
                path: 'a/b/c',
                children: [
                  {
                    kind: 'folder',
                    name: 'd',
                    path: 'a/b/c/d',
                    children: [
                      {
                        kind: 'file',
                        name: 'deep.ts',
                        path: 'a/b/c/d/deep.ts',
                        entry,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ])
  })

  it('preserves spaces and unicode in folder and file names', () => {
    const tree = buildChangeTree([
      { path: 'café/naïve file.txt', status: 'M' as const },
      { path: 'emoji/🚀.ts', status: 'A' as const },
    ])
    expect(tree.map((node) => node.name)).toEqual(['café', 'emoji'])
    const cafe = tree[0]
    if (cafe.kind !== 'folder') throw new Error('expected folder')
    expect(cafe.path).toBe('café')
    expect(cafe.children).toEqual([
      {
        kind: 'file',
        name: 'naïve file.txt',
        path: 'café/naïve file.txt',
        entry: { path: 'café/naïve file.txt', status: 'M' },
      },
    ])
    const emoji = tree[1]
    if (emoji.kind !== 'folder') throw new Error('expected folder')
    expect(emoji.children[0].name).toBe('🚀.ts')
  })

  it('sorts sibling folders and files case-insensitively', () => {
    const tree = buildChangeTree([
      { path: 'zeta.ts', status: 'M' as const },
      { path: 'Alpha.ts', status: 'M' as const },
      { path: 'beta/x.ts', status: 'M' as const },
      { path: 'Gamma/y.ts', status: 'M' as const },
    ])
    expect(tree.map((node) => node.name)).toEqual([
      'beta',
      'Gamma',
      'Alpha.ts',
      'zeta.ts',
    ])
  })
})
