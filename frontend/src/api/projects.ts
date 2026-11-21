/** Projects: real folders that group OpenCode sessions. */
import type { Project } from '../types'
import { del, getJSON, postJSON } from './client'

export function listProjects(): Promise<Project[]> {
  return getJSON<Project[]>('/api/projects')
}

export function addProject(path: string): Promise<Project> {
  return postJSON<Project>('/api/projects', { path })
}

export function deleteProject(projectId: number): Promise<void> {
  return del(`/api/projects/${projectId}`)
}
