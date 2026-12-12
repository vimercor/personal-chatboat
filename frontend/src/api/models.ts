/** Model catalog from the backend (fetched from the configured provider). */
import { getJSON } from './client'

export interface ModelOption {
  /** Canonical provider/model ID, e.g. "deepseek/deepseek-v4-pro". */
  id: string
  name: string
  providerID: string
  modelID: string
  status: string
  variants: Array<{ id: string }>
}

export function listModels(): Promise<ModelOption[]> {
  return getJSON<{ models: ModelOption[] }>('/api/models').then((r) => r.models)
}
