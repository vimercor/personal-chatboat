import { afterEach, describe, it, expect, vi } from 'vitest'
import { ApiError } from './client'
import {
  gitDiff,
  gitStatus,
  listWorkspaceFiles,
  parseCommandDraft,
  readWorkspaceFile,
  WorkspaceConflictError,
  writeWorkspaceFile,
  type GitDiff,
  type WorkspaceFile,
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
            revision: 'abc123',
            writable: true,
            read_only_reason: null,
          }),
          { status: 200 },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    await listWorkspaceFiles(7)
    const file = await readWorkspaceFile(7, 'dir with space/café.py')

    expect(file).toMatchObject({
      revision: 'abc123',
      writable: true,
      read_only_reason: null,
    })
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/opencode/workspace/listing?thread_id=7',
    )
    expect(fetchMock.mock.calls[1][0]).toBe(
      '/api/opencode/workspace/file?thread_id=7&path=dir+with+space%2Fcaf%C3%A9.py',
    )
  })

  it('sends a file write with its revision', async () => {
    const saved: WorkspaceFile = {
      path: 'a b.txt',
      content: 'two\n',
      size: 4,
      binary: false,
      too_large: false,
      revision: 'def456',
      writable: true,
      read_only_reason: null,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(saved), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(writeWorkspaceFile(7, 'a b.txt', 'two\n', 'abc')).resolves.toEqual(
      saved,
    )
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/opencode/workspace/file')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({
      thread_id: 7,
      path: 'a b.txt',
      content: 'two\n',
      revision: 'abc',
    })
  })

  it('turns a 409 into a typed conflict', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          detail: 'file changed on disk',
          revision: 'r2',
          size: 6,
          content: 'other\n',
          binary: false,
          too_large: false,
          deleted: false,
        }),
        { status: 409 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const error = await writeWorkspaceFile(7, 'a.txt', 'mine\n', 'old').catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(WorkspaceConflictError)
    expect(error).toMatchObject({
      revision: 'r2',
      content: 'other\n',
      size: 6,
      binary: false,
      too_large: false,
      deleted: false,
    })
  })

  it('keeps the nulls of a conflict with a deleted file', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          detail: 'file changed on disk',
          revision: null,
          size: 0,
          content: null,
          binary: false,
          too_large: false,
          deleted: true,
        }),
        { status: 409 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const error = await writeWorkspaceFile(7, 'a.txt', 'mine\n', 'old').catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(WorkspaceConflictError)
    expect(error).toMatchObject({ revision: null, content: null, deleted: true })
  })

  it('does not read a 409 without a conflict body as a conflict', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'not a conflict' }), { status: 409 }),
      )
      .mockResolvedValueOnce(new Response('not json', { status: 409 }))
    vi.stubGlobal('fetch', fetchMock)

    const missingRevision = await writeWorkspaceFile(7, 'a.txt', 'x', 'r').catch(
      (caught: unknown) => caught,
    )
    expect(missingRevision).toBeInstanceOf(ApiError)
    expect(missingRevision).toMatchObject({ status: 409, detail: 'not a conflict' })

    const notJSON = await writeWorkspaceFile(7, 'a.txt', 'x', 'r').catch(
      (caught: unknown) => caught,
    )
    expect(notJSON).toBeInstanceOf(ApiError)
    expect(notJSON).toMatchObject({ status: 409 })
  })

  it('rejects a refused save with the server detail', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'path is a symlink' }), { status: 400 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const error = await writeWorkspaceFile(7, 'a.txt', 'x', 'r').catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 400, detail: 'path is a symlink' })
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

  it('bypasses the server cache when refresh is requested', async () => {
    const body = {
      workspace: '/ws',
      repo: '/ws',
      is_repo: true,
      files: [],
      truncated: false,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(gitStatus(7, { refresh: true })).resolves.toEqual(body)
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/opencode/git/status?thread_id=7&refresh=1',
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
