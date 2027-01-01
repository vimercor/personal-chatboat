import { describe, expect, it } from 'vitest'
import type { ToolCall } from '../types'
import { mergeChangeLists, toolTimelineFiles } from './toolTimeline'

function call(name: string, input: unknown, id = '1'): ToolCall {
  return { id, name, input, status: 'success' }
}

describe('toolTimelineFiles', () => {
  it('resolves relative paths and maps write to A and edit/patch to M', () => {
    const files = toolTimelineFiles([
      call('edit', { filePath: 'src/a.ts' }, '1'),
      call('patch', { path: 'src/b.ts' }, '2'),
      call('write', { file: 'src/c.ts' }, '3'),
    ])
    expect(files).toEqual([
      { path: 'src/a.ts', status: 'M', tool: 'edit' },
      { path: 'src/b.ts', status: 'M', tool: 'patch' },
      { path: 'src/c.ts', status: 'A', tool: 'write' },
    ])
  })

  it('maps absolute paths inside the workspace to workspace-relative paths', () => {
    const files = toolTimelineFiles(
      [
        call('edit', { path: '/ws/src/a.ts' }, '1'),
        call('write', { path: '/ws/new.ts' }, '2'),
      ],
      '/ws',
    )
    expect(files).toEqual([
      { path: 'src/a.ts', status: 'M', tool: 'edit' },
      { path: 'new.ts', status: 'A', tool: 'write' },
    ])
  })

  it('ignores read and other tools as well as invalid and traversal paths', () => {
    const files = toolTimelineFiles(
      [
        call('read', { path: 'src/a.ts' }, '1'),
        call('bash', { path: 'src/b.ts' }, '2'),
        call('edit', { path: '/outside/c.ts' }, '3'),
        call('edit', { path: '../escape.ts' }, '4'),
        call('write', { path: 'dir/' }, '5'),
        call('write', { path: '/ws/../escape.ts' }, '6'),
        call('edit', { path: 'src/ok.ts' }, '7'),
      ],
      '/ws',
    )
    expect(files).toEqual([{ path: 'src/ok.ts', status: 'M', tool: 'edit' }])
  })

  it('keeps first-seen order and updates status/tool to the latest call', () => {
    const files = toolTimelineFiles([
      call('write', { path: 'a.ts' }, '1'),
      call('edit', { path: 'b.ts' }, '2'),
      call('edit', { path: 'a.ts' }, '3'),
    ])
    expect(files).toEqual([
      { path: 'a.ts', status: 'M', tool: 'edit' },
      { path: 'b.ts', status: 'M', tool: 'edit' },
    ])
  })
})

describe('mergeChangeLists', () => {
  it('preserves git order, upgrades both paths and keeps git status', () => {
    const merged = mergeChangeLists(
      [
        { path: 'a.ts', status: 'M' },
        { path: 'b.ts', status: 'D' },
      ],
      [
        { path: 'b.ts', status: 'M', tool: 'edit' },
        { path: 'c.ts', status: 'A', tool: 'write' },
      ],
    )
    expect(merged).toEqual([
      { path: 'a.ts', status: 'M', origin: 'git' },
      { path: 'b.ts', status: 'D', origin: 'both', tool: 'edit' },
      { path: 'c.ts', status: 'A', origin: 'tool', tool: 'write' },
    ])
  })

  it('appends tool-only paths in tool order after git files', () => {
    const merged = mergeChangeLists(
      [{ path: 'a.ts', status: 'A' }],
      [
        { path: 'z.ts', status: 'M', tool: 'edit' },
        { path: 'y.ts', status: 'A', tool: 'write' },
      ],
    )
    expect(merged).toEqual([
      { path: 'a.ts', status: 'A', origin: 'git' },
      { path: 'z.ts', status: 'M', origin: 'tool', tool: 'edit' },
      { path: 'y.ts', status: 'A', origin: 'tool', tool: 'write' },
    ])
  })

  it('carries git churn onto merged rows and omits it when absent', () => {
    const merged = mergeChangeLists(
      [
        { path: 'a.ts', status: 'M', additions: 4, deletions: 1 },
        { path: 'b.ts', status: 'A' },
      ],
      [{ path: 'c.ts', status: 'A', tool: 'write' }],
    )
    expect(merged).toEqual([
      {
        path: 'a.ts',
        status: 'M',
        origin: 'git',
        additions: 4,
        deletions: 1,
      },
      { path: 'b.ts', status: 'A', origin: 'git' },
      { path: 'c.ts', status: 'A', origin: 'tool', tool: 'write' },
    ])
  })
})
