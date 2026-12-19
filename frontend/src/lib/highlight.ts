/** Shared highlight.js registry used by chat code blocks and the file viewer. */
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

const LANGUAGES = {
  bash,
  css,
  go,
  java,
  javascript,
  js: javascript,
  jsx: javascript,
  json,
  markdown,
  md: markdown,
  python,
  py: python,
  rust,
  sql,
  typescript,
  ts: typescript,
  tsx: typescript,
  xml,
  html: xml,
  yaml,
  yml: yaml,
}

let registered = false

/** Highlight known languages; unknown or missing languages stay as plain code. */
export function highlightCode(code: string, language: string | null): string | null {
  if (!language || !(language in LANGUAGES)) return null
  if (!registered) {
    for (const [name, definition] of Object.entries(LANGUAGES)) {
      hljs.registerLanguage(name, definition)
    }
    registered = true
  }
  try {
    return hljs.highlight(code, { language }).value
  } catch {
    return null
  }
}

const EXTENSIONS: Record<string, string> = {
  bash: 'bash',
  sh: 'bash',
  css: 'css',
  go: 'go',
  java: 'java',
  js: 'javascript',
  jsx: 'javascript',
  json: 'json',
  md: 'markdown',
  py: 'python',
  rs: 'rust',
  sql: 'sql',
  ts: 'typescript',
  tsx: 'typescript',
  html: 'xml',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
}

export function languageForPath(path: string): string | null {
  const name = path.split('/').pop() ?? path
  if (name === 'Dockerfile') return 'bash'
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return EXTENSIONS[ext] ?? null
}
