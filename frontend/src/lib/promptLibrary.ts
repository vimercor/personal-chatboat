export const PROMPTS_STORAGE_KEY = 'chatbot.prompts'

export interface PromptTemplate {
  id: string
  title: string
  body: string
}

const VARIABLE_PATTERN = /\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g

function isPromptTemplate(value: unknown): value is PromptTemplate {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.title === 'string' &&
    entry.title.trim().length > 0 &&
    typeof entry.body === 'string' &&
    entry.body.trim().length > 0
  )
}

export function readPrompts(): PromptTemplate[] {
  try {
    const raw = localStorage.getItem(PROMPTS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(isPromptTemplate)
      .map((entry) => ({ id: entry.id, title: entry.title, body: entry.body }))
  } catch {
    return []
  }
}

export function writePrompts(prompts: PromptTemplate[]): void {
  try {
    localStorage.setItem(PROMPTS_STORAGE_KEY, JSON.stringify(prompts))
  } catch {
    // Storage may be unavailable (private mode / quota); prompts stay in memory.
  }
}

export function upsertPrompt(
  prompts: PromptTemplate[],
  template: PromptTemplate,
): PromptTemplate[] {
  const index = prompts.findIndex((entry) => entry.id === template.id)
  if (index === -1) return [...prompts, template]
  const next = prompts.slice()
  next[index] = template
  return next
}

export function deletePrompt(
  prompts: PromptTemplate[],
  id: string,
): PromptTemplate[] {
  return prompts.filter((entry) => entry.id !== id)
}

export function newPromptId(): string {
  const random = Math.random().toString(36).slice(2, 8)
  return `${Date.now().toString(36)}-${random}`
}

export function extractTemplateVariables(body: string): string[] {
  const names: string[] = []
  for (const match of body.matchAll(VARIABLE_PATTERN)) {
    const name = match[1]
    if (!names.includes(name)) names.push(name)
  }
  return names
}

export function renderTemplate(
  body: string,
  values: Record<string, string>,
): string {
  return body.replace(VARIABLE_PATTERN, (_match, name: string) => {
    return values[name] ?? ''
  })
}

export function applyPromptDraft(draft: string, rendered: string): string {
  if (draft.trim() === '') return rendered
  return `${draft.trimEnd()}\n\n${rendered}`
}
