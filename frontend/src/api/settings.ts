/** Persisted Enhance settings (model + instruction) from the backend. */
import { getJSON, putJSON, request } from './client'

export interface EnhanceSettingsValues {
  /** OpenRouter `provider/model` ID used for the rewrite. */
  model: string
  /** Instruction prepended to the draft before the rewrite request. */
  prompt: string
}

export interface ThemeSetting {
  theme: string
}

export function getTheme(): Promise<ThemeSetting> {
  return getJSON<ThemeSetting>('/api/settings/theme')
}

export function updateTheme(theme: string): Promise<ThemeSetting> {
  return putJSON<ThemeSetting>('/api/settings/theme', { theme })
}

export function getEnhanceSettings(): Promise<EnhanceSettingsValues> {
  return getJSON<EnhanceSettingsValues>('/api/settings/enhance')
}

export function updateEnhanceSettings(
  input: EnhanceSettingsValues,
): Promise<EnhanceSettingsValues> {
  return putJSON<EnhanceSettingsValues>('/api/settings/enhance', input)
}

export function resetEnhanceSettings(): Promise<EnhanceSettingsValues> {
  return request<EnhanceSettingsValues>('/api/settings/enhance', {
    method: 'DELETE',
  })
}

export interface WorkspaceRootsValues {
  /** User-added roots persisted in Settings. */
  roots: string[]
  /** Every effective root, including env roots and the workspace. */
  allowed: string[]
  /** Default workspace folder. */
  workspace: string
}

export function getWorkspaceRoots(): Promise<WorkspaceRootsValues> {
  return getJSON<WorkspaceRootsValues>('/api/settings/workspaces')
}

export function updateWorkspaceRoots(
  roots: string[],
): Promise<WorkspaceRootsValues> {
  return putJSON<WorkspaceRootsValues>('/api/settings/workspaces', { roots })
}

export function getCompactionModel(): Promise<{ model: string }> {
  return getJSON<{ model: string }>('/api/settings/compaction/model')
}

export function updateCompactionModel(model: string): Promise<{ model: string }> {
  return putJSON<{ model: string }>('/api/settings/compaction/model', { model })
}
