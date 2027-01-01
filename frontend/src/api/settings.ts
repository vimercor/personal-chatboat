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

export function getSuggestionsModel(): Promise<{ model: string }> {
  return getJSON<{ model: string }>('/api/settings/suggestions/model')
}

export function updateSuggestionsModel(model: string): Promise<{ model: string }> {
  return putJSON<{ model: string }>('/api/settings/suggestions/model', { model })
}

export interface ProviderStatus {
  /** Provider base URL the backend will call. */
  base_url: string
  /** Whether a key is stored. */
  configured: boolean
  /** Masked hint (last four characters) or dots; never the full key. */
  hint: string
  /** Absent on older backends; false means OpenCode did not come back. */
  opencode_reloaded?: boolean
}

export function getProvider(): Promise<ProviderStatus> {
  return getJSON<ProviderStatus>('/api/settings/provider')
}

export function saveProviderKey(key: string): Promise<ProviderStatus> {
  return putJSON<ProviderStatus>('/api/settings/provider', { key })
}

export function removeProviderKey(): Promise<ProviderStatus> {
  return request<ProviderStatus>('/api/settings/provider', { method: 'DELETE' })
}
