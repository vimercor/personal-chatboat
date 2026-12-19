/** Projects: real folders that group OpenCode sessions. */
import type { Project } from '../types'
import { del, getJSON, postJSON, postVoid, request } from './client'

export function listProjects(): Promise<Project[]> {
  return getJSON<Project[]>('/api/projects')
}

export function addProject(path: string): Promise<Project> {
  return postJSON<Project>('/api/projects', { path })
}

/** Mark a project as opened now so it sorts first in the rail. */
export function touchProject(projectId: number): Promise<void> {
  return postVoid(`/api/projects/${projectId}/touch`, {})
}

/** Rename the project's display label; the folder on disk never changes. */
export function renameProject(projectId: number, name: string): Promise<Project> {
  return request<Project>(`/api/projects/${projectId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
}

export function deleteProject(projectId: number): Promise<void> {
  return del(`/api/projects/${projectId}`)
}
