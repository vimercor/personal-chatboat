/** Memory API wrappers: list thread memory entries and remove one entry. */
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError } from './client'
import { deleteMemoryEntry, getThreadMemory, type MemoryEntry } from './memory'

afterEach(() => vi.unstubAllGlobals())

const entry: MemoryEntry = {
  scope: 'agent',
  file: 'USER.md',
  index: 0,
  text: 'Prefers concise answers',
}

it('fetches the memory entries for a thread', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ entries: [entry] }), { status: 200 }),
    )
  vi.stubGlobal('fetch', fetchMock)

  await expect(getThreadMemory(10)).resolves.toEqual([entry])
  expect(fetchMock.mock.calls[0][0]).toBe('/api/threads/10/memory')
})

it('deletes an entry by scope, file, index and text and returns the refreshed list', async () => {
  const trimmed: MemoryEntry[] = [{ ...entry, index: 1, text: 'Uses pnpm' }]
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ entries: trimmed }), { status: 200 }),
    )
  vi.stubGlobal('fetch', fetchMock)

  await expect(deleteMemoryEntry(10, entry)).resolves.toEqual(trimmed)
  expect(fetchMock.mock.calls[0][0]).toBe('/api/threads/10/memory/entries')
  expect(fetchMock.mock.calls[0][1].method).toBe('DELETE')
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(entry)
})

it('surfaces a stale-entry conflict as an ApiError with the backend detail', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ detail: 'memory changed; reload' }), {
        status: 409,
      }),
    )
  vi.stubGlobal('fetch', fetchMock)

  const error = await deleteMemoryEntry(10, entry).catch((err) => err)
  expect(error).toBeInstanceOf(ApiError)
  expect((error as ApiError).status).toBe(409)
  expect((error as ApiError).detail).toBe('memory changed; reload')
})
