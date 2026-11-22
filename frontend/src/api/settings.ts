/** Persisted Enhance settings (model + instruction) from the backend. */
import { getJSON, putJSON, request } from './client'

export interface EnhanceSettingsValues {
  /** OpenRouter `provider/model` ID used for the rewrite. */
  model: string
  /** Instruction prepended to the draft before the rewrite request. */
  prompt: string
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
