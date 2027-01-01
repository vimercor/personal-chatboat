import { describe, it, expect } from 'vitest'
import { terminalCommand } from './toolTerminal'
import type { ToolCall } from '../types'

function call(name: string, input?: unknown): ToolCall {
  return { id: 't1', name, status: 'success', input }
}

describe('terminalCommand', () => {
  it.each(['bash', 'BASH', 'Shell', 'sh', 'exec', 'terminal'])(
    'detects shell-like tool name %s',
    (name) => {
      expect(terminalCommand(call(name, { command: 'npm test' }))).toBe('npm test')
    },
  )

  it.each([
    'mcp__bash',
    'run_shell',
    'shell-exec',
    'runShell',
    'terminal:open',
  ])('matches shell-like name as a word token: %s', (name) => {
    expect(terminalCommand(call(name, { command: 'ls' }))).toBe('ls')
  })

  it.each(['read', 'edit', 'grep', 'glob', 'finish', 'share', 'bashful'])(
    'ignores non-shell tool name %s',
    (name) => {
      expect(terminalCommand(call(name, { command: 'ls' }))).toBeNull()
    },
  )

  it('accepts cmd as a fallback and trims surrounding whitespace', () => {
    expect(terminalCommand(call('bash', { cmd: '  echo hi  ' }))).toBe('echo hi')
    expect(terminalCommand(call('bash', { command: '  ls -la\n' }))).toBe('ls -la')
  })

  it('prefers command and falls back to cmd when command is empty', () => {
    expect(
      terminalCommand(call('bash', { command: 'pwd', cmd: 'ls' })),
    ).toBe('pwd')
    expect(terminalCommand(call('bash', { command: '   ', cmd: 'ls' }))).toBe('ls')
  })

  it('returns null for missing, empty or non-string commands', () => {
    expect(terminalCommand(call('bash'))).toBeNull()
    expect(terminalCommand(call('bash', null))).toBeNull()
    expect(terminalCommand(call('bash', 'npm test'))).toBeNull()
    expect(terminalCommand(call('bash', { command: '' }))).toBeNull()
    expect(terminalCommand(call('bash', { command: '   ' }))).toBeNull()
    expect(terminalCommand(call('bash', { command: 42 }))).toBeNull()
    expect(terminalCommand(call('bash', { cmd: ['ls'] }))).toBeNull()
    expect(terminalCommand(call('bash', []))).toBeNull()
  })
})
