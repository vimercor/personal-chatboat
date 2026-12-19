import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  listWorkspaceFiles,
  parseCommandDraft,
  readWorkspaceFile,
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
