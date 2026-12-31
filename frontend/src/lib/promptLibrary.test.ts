import { beforeEach, describe, expect, it } from 'vitest'
import {
  PROMPTS_STORAGE_KEY,
  applyPromptDraft,
  deletePrompt,
  extractTemplateVariables,
  newPromptId,
  readPrompts,
  renderTemplate,
  upsertPrompt,
  writePrompts,
} from './promptLibrary'

beforeEach(() => localStorage.clear())

describe('promptLibrary', () => {
  it('reads empty for missing or corrupt storage and writes round-trip', () => {
    expect(readPrompts()).toEqual([])
    localStorage.setItem(PROMPTS_STORAGE_KEY, 'not json')
    expect(readPrompts()).toEqual([])
    writePrompts([{ id: 'p1', title: 'Fix', body: 'Fix {{file}}' }])
    expect(readPrompts()).toEqual([{ id: 'p1', title: 'Fix', body: 'Fix {{file}}' }])
  })

  it('ignores malformed stored entries and keeps valid ones', () => {
    localStorage.setItem(
      PROMPTS_STORAGE_KEY,
      JSON.stringify([
        { id: 'p1', title: 'Good', body: 'Body' },
        { id: '', title: 'NoId', body: 'Body' },
        { id: 'p2', title: '', body: 'Body' },
        { id: 'p3', title: 'NoBody', body: '   ' },
        'bad',
        null,
      ]),
    )
    expect(readPrompts()).toEqual([{ id: 'p1', title: 'Good', body: 'Body' }])
  })

  it('upserts by id and deletes by id', () => {
    let prompts = upsertPrompt([], { id: 'p1', title: 'A', body: 'A' })
    prompts = upsertPrompt(prompts, { id: 'p1', title: 'B', body: 'B' })
    expect(prompts).toEqual([{ id: 'p1', title: 'B', body: 'B' }])
    expect(deletePrompt(prompts, 'p1')).toEqual([])
  })

  it('extracts unique variables in order and renders every occurrence', () => {
    expect(extractTemplateVariables('Hi {{name}}, again {{ name }} and {{repo}}'))
      .toEqual(['name', 'repo'])
    expect(renderTemplate('Hi {{name}} {{name}} {{repo}}', { name: 'Ana', repo: 'app' }))
      .toBe('Hi Ana Ana app')
    expect(renderTemplate('Hi {{missing}}', {})).toBe('Hi ')
  })

  it('applies to empty drafts directly and appends to non-empty drafts', () => {
    expect(applyPromptDraft('', 'Hello')).toBe('Hello')
    expect(applyPromptDraft('  ', 'Hello')).toBe('Hello')
    expect(applyPromptDraft('existing\n', 'Hello')).toBe('existing\n\nHello')
  })

  it('generates non-empty unique prompt ids', () => {
    const a = newPromptId()
    const b = newPromptId()
    expect(a).toBeTruthy()
    expect(b).toBeTruthy()
    expect(a).not.toBe(b)
  })
})
