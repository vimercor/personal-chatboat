/** Folder API wrappers and the thread-move call. */
import { afterEach, expect, it, vi } from 'vitest'
import { createFolder, deleteFolder, listFolders, updateFolder } from './folders'
import { moveThread } from './threads'

afterEach(() => vi.unstubAllGlobals())

it('lists, creates, updates, and deletes folders', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 1, name: 'Work' }), { status: 201 }),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 1, name: 'Inbox' }), { status: 200 }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchMock)

  await listFolders(7)
  await createFolder(7, 'Work')
  await updateFolder(1, { name: 'Inbox' })
  await deleteFolder(1)

  expect(fetchMock.mock.calls[0][0]).toBe('/api/projects/7/folders')
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ name: 'Work' })
  expect(fetchMock.mock.calls[2][0]).toBe('/api/folders/1')
  expect(fetchMock.mock.calls[3][0]).toBe('/api/folders/1')
})

it('moves a thread and accepts null to unfile', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ id: 3, folder_id: null }), { status: 200 }),
    )
  vi.stubGlobal('fetch', fetchMock)

  await moveThread(3, null)

  expect(fetchMock.mock.calls[0][0]).toBe('/api/threads/3/folder')
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ folder_id: null })
})
