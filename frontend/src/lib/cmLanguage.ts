/**
 * Language support chosen by file path.
 *
 * Direct `@codemirror/lang-*` imports instead of `@codemirror/language-data`:
 * we claim a fixed set of extensions, and the metadata index plus its async
 * `load()` would both add weight and race when files are opened quickly.
 */
import type { Extension } from '@codemirror/state'
import { StreamLanguage } from '@codemirror/language'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { markdown } from '@codemirror/lang-markdown'
import { rust } from '@codemirror/lang-rust'
import { sql } from '@codemirror/lang-sql'
import { go } from '@codemirror/lang-go'
import { java } from '@codemirror/lang-java'
import { html } from '@codemirror/lang-html'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'

const BY_EXTENSION: Record<string, () => Extension> = {
  bash: () => StreamLanguage.define(shell),
  css: () => css(),
  go: () => go(),
  java: () => java(),
  javascript: () => javascript(),
  js: () => javascript(),
  jsx: () => javascript({ jsx: true }),
  json: () => json(),
  markdown: () => markdown(),
  md: () => markdown(),
  python: () => python(),
  py: () => python(),
  rust: () => rust(),
  rs: () => rust(),
  sh: () => StreamLanguage.define(shell),
  sql: () => sql(),
  ts: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  typescript: () => javascript({ typescript: true }),
  html: () => html(),
  xml: () => xml(),
  yaml: () => yaml(),
  yml: () => yaml(),
}

const BY_NAME: Record<string, () => Extension> = {
  Dockerfile: () => StreamLanguage.define(shell),
}

/** Language extension for *path*; unknown files stay plain text. */
export function languageForPath(path: string): Extension {
  const name = path.split('/').pop() ?? path
  const byName = Object.hasOwn(BY_NAME, name) ? BY_NAME[name] : undefined
  if (byName !== undefined) return byName()
  const extension = name.includes('.')
    ? name.split('.').pop()!.toLowerCase()
    : ''
  const factory = Object.hasOwn(BY_EXTENSION, extension)
    ? BY_EXTENSION[extension]
    : undefined
  return factory === undefined ? [] : factory()
}
