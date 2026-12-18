/** Minimal Node types used by test-only source guards. */
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function readdirSync(path: string, options: { recursive: true }): string[]
}

declare module 'node:path' {
  export function join(...parts: string[]): string
}
