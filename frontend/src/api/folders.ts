/** Project folders: flat named drawers that group sessions. */
import type { Folder } from '../types'
import { del, getJSON, postJSON, request } from './client'

export function listFolders(projectId: number): Promise<Folder[]> {
  return getJSON<Folder[]>(`/api/projects/${projectId}/folders`)
}

export function createFolder(projectId: number, name: string): Promise<Folder> {
  return postJSON<Folder>(`/api/projects/${projectId}/folders`, { name })
}

export function updateFolder(
  folderId: number,
  input: { name?: string; position?: number },
): Promise<Folder> {
  return request<Folder>(`/api/folders/${folderId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function deleteFolder(folderId: number): Promise<void> {
  return del(`/api/folders/${folderId}`)
}
