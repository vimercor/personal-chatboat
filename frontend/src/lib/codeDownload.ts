/** Download a code block as a text file with a language-appropriate extension. */

const EXTENSIONS: Record<string, string> = {
  bash: 'sh',
  css: 'css',
  html: 'html',
  js: 'js',
  jsx: 'jsx',
  json: 'json',
  markdown: 'md',
  md: 'md',
  py: 'py',
  python: 'py',
  sh: 'sh',
  sql: 'sql',
  ts: 'ts',
  tsx: 'tsx',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
}

export function extensionFor(language: string | null): string {
  if (!language) return 'txt'
  return EXTENSIONS[language] ?? 'txt'
}

export function downloadText(text: string, filename: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
