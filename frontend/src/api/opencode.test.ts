import { afterEach, describe, it, expect, vi } from 'vitest'
import { ApiError } from './client'
import {
  gitDiff,
  gitStatus,
  listWorkspaceFiles,
  parseCommandDraft,
  readWorkspaceFile,
  type GitDiff,
} from './opencode'

const commands = [{ name: 'deja' }, { name: 'deja:deja' }, { name: 'goal' }]

afterEach(() => vi.unstubAllGlobals())

describe('parseCommandDraft', () => {
  it('parses a known command with arguments', () => {
    expect(parseCommandDraft('/deja opencode agents', commands)).toEqual({
      name: 'deja',
      args: 'opencode agents',
    })
  })

  it('parses a known command without arguments, ignoring surrounding whitespace', () => {
    expect(parseCommandDraft('  /deja  ', commands)).toEqual({
      name: 'deja',
      args: '',
    })
  })

  it('parses colon-namespaced commands', () => {
    expect(parseCommandDraft('/deja:deja foo', commands)).toEqual({
      name: 'deja:deja',
      args: 'foo',
    })
  })

  it('returns null for an unknown command', () => {
    expect(parseCommandDraft('/nope x', commands)).toBeNull()
  })

  it('returns null for plain text', () => {
    expect(parseCommandDraft('hello', commands)).toBeNull()
  })

  it('returns null for a path-like leading slash', () => {
    expect(parseCommandDraft('/tmp/x is empty', commands)).toBeNull()
  })

  it('returns null for an empty string', () => {
    expect(parseCommandDraft('', commands)).toBeNull()
  })
})

describe('workspace file API', () => {
  it('lists and reads files with spaces and non-ASCII names', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ workspace: '/ws', files: [], truncated: false }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            path: 'dir with space/café.py',
            content: 'print(1)\n',
            size: 9,
            binary: false,
            too_large: false,
          }),
          { status: 200 },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    await listWorkspaceFiles(7)
    await readWorkspaceFile(7, 'dir with space/café.py')

    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/opencode/workspace/listing?thread_id=7',
    )
    expect(fetchMock.mock.calls[1][0]).toBe(
      '/api/opencode/workspace/file?thread_id=7&path=dir+with+space%2Fcaf%C3%A9.py',
    )
  })
})

describe('git', () => {
  it('fetches the changed files for a thread', async () => {
    const body = {
      workspace: '/ws',
      repo: '/ws',
      is_repo: true,
      files: [
        { path: 'a.txt', status: 'M' },
        { path: 'new.txt', status: 'A' },
      ],
      truncated: false,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(gitStatus(7)).resolves.toEqual(body)
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/opencode/git/status?thread_id=7',
    )
  })

  it('passes both diff sides through, leaving them nullable', async () => {
    const body = {
      path: 'a.txt',
      patch: '+two\n',
      truncated: false,
      deleted: false,
      head: 'one\n',
      worktree: 'two\n',
      binary: false,
      sides_truncated: false,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const diff: GitDiff = await gitDiff(7, 'a.txt')
    expect(diff.head).toBe('one\n')
    expect(diff.worktree).toBe('two\n')
    expect(diff.binary).toBe(false)
    expect(diff.sides_truncated).toBe(false)
  })

  it('fetches one file diff and encodes spaces in the path', async () => {
    const body = {
      path: 'a b.txt',
      patch: 'diff --git a/a b.txt b/a b.txt\n',
      truncated: false,
      deleted: false,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(gitDiff(7, 'a b.txt')).resolves.toEqual(body)
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/opencode/git/diff?thread_id=7&path=a+b.txt',
    )
  })

  it('rejects with ApiError carrying the status and server detail', async () => {
    const detail = 'Thread 7 is not backed by an OpenCode session.'
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ detail }), { status: 404 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const error = await gitStatus(7).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, detail })
  })
})
