/** Conversation column: loads the thread's messages and streams new turns. */
import { useEffect, useRef, useState } from 'react'
import { useCopy } from '../hooks/useCopy'
import { useChat } from '../hooks/useChat'
import type { UseChatResult } from '../hooks/useChat'
import {
  getOpenCodeCommands,
  getOpenCodeConfig,
  getOpenCodeModels,
  getOpenCodeSession,
  getOpenCodeSkills,
  switchOpenCodeAgent,
  switchOpenCodeModel,
} from '../api/opencode'
import type {
  OpenCodeCommand,
  OpenCodeModel,
  OpenCodeSkill,
} from '../api/opencode'
import type { PermissionDecision, PermissionRequest, ToolCall, Usage } from '../types'
import { MessageRow } from './MessageRow'

export interface ChatViewProps {
  threadId: number
  /**
   * Documented superset: an already-running useChat instance owned by the
   * parent (App). When given, the shared instance powers the message list so
   * the Composer's sends stream live into this view instead of running a
   * second, disconnected hook. Defaults to a private useChat(threadId).
   */
  chat?: UseChatResult
  /**
   * Documented superset: forks the thread at a message id (new thread on the
   * same agent with the conversation prefix); parent switches to the fork.
   */
  onForkThread?: (messageId: number) => void | Promise<void>
  /** Prefills the composer draft (message menu → Reply). */
  onReply?: (content: string) => void
  /** Deletes a message and everything after it; parent refreshes the list. */
  onDeleteMessage?: (messageId: number) => void | Promise<void>
  /** Active agent's name — powers the assistant role badge's initial. */
  agentName?: string
  /** Thread title for the header's Copy-chat control. */
  threadTitle?: string
  /** Project name shown before the title, OpenCode-style. */
  projectName?: string
  /** Which backend answers this thread; OpenCode hides local edit actions. */
  engine?: 'openrouter' | 'opencode'
}

export function ChatView({
  threadId,
  chat,
  onForkThread,
  onReply,
  agentName,
  threadTitle,
  projectName,
  engine,
}: ChatViewProps) {
  const owned = useChat(threadId, engine)
  const {
    messages,
    toolCalls,
    permissions,
    usage,
    replyPermission,
    redoMessage,
    editMessage,
    deleteMessage,
    isStreaming,
    error,
  } = chat ?? owned
  // OpenCode sessions are managed server-side; message edits/reverts go through
  // the OpenCode revert API rather than local row manipulation.
  const isOpenCode = engine === 'opencode'
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Any user message is editable: the backend drops it and everything after
  // it, then re-runs with the new text. Rows before the last one warn first.
  let lastUserIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIndex = i
      break
    }
  }

  return (
    <div className="flex flex-1 flex-col overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto flex w-full max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)] max-md:pt-[var(--space-10)]">
        {threadTitle && (
          <ChatHeader
            title={threadTitle}
            projectName={projectName}
            messages={messages}
          />
        )}
        {messages.map((message, index) => {
          const isLast = index === messages.length - 1
          // Turn divider before each new question (except the first message),
          // like desktop chat apps: quiet hairline separating turns.
          const showTurnDivider = message.role === 'user' && index > 0
          const canRedo = message.role === 'assistant' && isLast && !isStreaming
          const canEdit = message.role === 'user' && !isStreaming
          const removed = messages.length - index - 1
          const editWarning =
            message.role === 'user' && index < lastUserIndex
              ? `Editing this message will remove ${removed} later message${removed === 1 ? '' : 's'}. Continue?`
              : undefined
          const canFork = !isStreaming && message.status !== 'streaming'
          return (
            <div key={message.id} className="contents">
              {showTurnDivider && (
                <hr
                  aria-hidden="true"
                  data-divider
                  className="w-full border-0"
                  style={{
                    borderTop: '1px solid var(--divider)',
                    margin: 'var(--space-2) 0',
                  }}
                />
              )}
              <MessageRow
                message={message}
                agentName={agentName}
                canRedo={canRedo}
                onRedo={canRedo ? () => void redoMessage(message.id) : undefined}
                canEdit={canEdit}
                onEdit={canEdit ? (content) => void editMessage(message.id, content) : undefined}
                editWarning={editWarning}
                canFork={canFork}
                onFork={canFork ? () => void onForkThread?.(message.id) : undefined}
                onReply={onReply}
                onDeleteMessage={
                  message.status !== 'streaming'
                    ? () => void deleteMessage(message.id)
                    : undefined
                }
              />
            </div>
          )
        })}
        {isOpenCode && (
          <div className="flex flex-col gap-[var(--space-2)]">
            {permissions.map((request) => (
              <PermissionCard
                key={request.id}
                request={request}
                onReply={(decision) => void replyPermission(request.id, decision)}
              />
            ))}
            {toolCalls.map((call) => (
              <ToolCallCard key={call.id} call={call} />
            ))}
            {usage && <UsageLine usage={usage} />}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-[var(--edge)] bg-[var(--accent-soft)] px-[var(--space-3)] py-[var(--space-2)] text-sm text-[var(--accent)]"
          >
            {error}
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}

/** Inline permission request with Allow once / Always allow / Deny. */
function PermissionCard({
  request,
  onReply,
}: {
  request: PermissionRequest
  onReply: (decision: PermissionDecision) => void
}) {
  if (request.status === 'resolved') {
    return (
      <div
        className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-xs"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
      >
        Permission {request.action} · {request.decision ?? 'resolved'}
      </div>
    )
  }
  return (
    <div
      role="alert"
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <p className="font-medium" style={{ color: 'var(--ink)' }}>
        Permission requested: {request.action}
      </p>
      {request.resources.length > 0 && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {request.resources.join('\n')}
        </pre>
      )}
      {request.message && (
        <p className="mt-[var(--space-1)] text-xs" style={{ color: 'var(--ink-muted)' }}>
          {request.message}
        </p>
      )}
      <div className="mt-[var(--space-2)] flex gap-[var(--space-2)]">
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          onClick={() => onReply('once')}
        >
          Allow once
        </button>
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          onClick={() => onReply('always')}
        >
          Always allow
        </button>
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--accent)' }}
          onClick={() => onReply('reject')}
        >
          Deny
        </button>
      </div>
    </div>
  )
}

/** Collapsible tool-call card: name, status, input and output. */
function ToolCallCard({ call }: { call: ToolCall }) {
  const detail = (value: unknown) =>
    typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return (
    <details
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <summary className="cursor-pointer" style={{ color: 'var(--ink)' }}>
        {call.name} · {call.status}
      </summary>
      {call.input != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {detail(call.input)}
        </pre>
      )}
      {call.output != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {detail(call.output)}
        </pre>
      )}
      {call.error != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--accent)' }}>
          {detail(call.error)}
        </pre>
      )}
    </details>
  )
}

/** Compact cost/token line for the latest OpenCode run. */
function UsageLine({ usage }: { usage: Usage }) {
  const tokens = usage.tokens
  let tokenText = ''
  if (tokens && typeof tokens === 'object') {
    const t = tokens as Record<string, unknown>
    const input = t.input ?? t.prompt
    const output = t.output ?? t.completion
    if (input != null || output != null) {
      tokenText = `${input ?? '?'} in / ${output ?? '?'} out tokens`
    }
  }
  const cost = typeof usage.cost === 'number' ? `$${usage.cost.toFixed(4)}` : null
  const parts = [cost, tokenText].filter(Boolean)
  if (parts.length === 0) return null
  return (
    <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
      {parts.join(' · ')}
    </p>
  )
}

/** OpenCode-only controls: agent/model pickers, slash commands, and skills. */
export function OpenCodeControls({
  threadId,
  disabled,
  onCommandSelected,
  onRunSkill,
  onAgentChange,
}: {
  threadId: number
  disabled: boolean
  onCommandSelected: (name: string) => void
  onRunSkill: (skillId: string) => void
  /** Reports the session's live agent after load and successful switches. */
  onAgentChange?: (agent: string) => void
}) {
  const [models, setModels] = useState<OpenCodeModel[]>([])
  const [commands, setCommands] = useState<OpenCodeCommand[]>([])
  const [skills, setSkills] = useState<OpenCodeSkill[]>([])
  const [agents, setAgents] = useState<string[]>([])
  const [agent, setAgent] = useState('')
  const [model, setModel] = useState('')
  const [variant, setVariant] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      getOpenCodeModels(),
      getOpenCodeCommands(),
      getOpenCodeSkills(),
      getOpenCodeSession(threadId),
      getOpenCodeConfig(),
    ])
      .then(([modelList, commandList, skillList, session, config]) => {
        if (cancelled) return
        setModels(modelList.models)
        setCommands(commandList.commands)
        setSkills(skillList.skills)
        setAgents(config.agents)
        setAgent(session.agent)
        const [base, selectedVariant = ''] = (session.model ?? '').split('#')
        setModel(base)
        setVariant(selectedVariant)
        onAgentChange?.(session.agent)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'OpenCode controls unavailable')
        }
      })
    return () => {
      cancelled = true
    }
  }, [threadId, onAgentChange])

  const variants =
    models.find((item) => item.id === model)?.variants ?? []

  async function handleModelChange(next: string) {
    const previousModel = model
    const previousVariant = variant
    setModel(next)
    setVariant('')
    setError(null)
    try {
      await switchOpenCodeModel(threadId, next)
    } catch (err) {
      setModel(previousModel)
      setVariant(previousVariant)
      setError(err instanceof Error ? err.message : 'Could not switch model')
    }
  }

  async function handleVariantChange(next: string) {
    const previous = variant
    setVariant(next)
    setError(null)
    try {
      await switchOpenCodeModel(threadId, next ? `${model}#${next}` : model)
    } catch (err) {
      setVariant(previous)
      setError(err instanceof Error ? err.message : 'Could not switch variant')
    }
  }

  async function handleAgentChange(next: string) {
    const previous = agent
    setAgent(next)
    setError(null)
    try {
      await switchOpenCodeAgent(threadId, next)
    } catch (err) {
      setAgent(previous)
      setError(err instanceof Error ? err.message : 'Could not switch agent')
      return
    }
    onAgentChange?.(next)
    try {
      const session = await getOpenCodeSession(threadId)
      const [base, selectedVariant = ''] = (session.model ?? '').split('#')
      setModel(base)
      setVariant(selectedVariant)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh session')
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-[var(--space-2)] text-xs">
      <label className="flex items-center gap-1" style={{ color: 'var(--ink-muted)' }}>
        Agent
        <select
          aria-label="OpenCode agent"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
          value={agent}
          disabled={disabled}
          onChange={(event) => void handleAgentChange(event.target.value)}
        >
          {agents.length === 0 && agent && <option value={agent}>{agent}</option>}
          {agents.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1" style={{ color: 'var(--ink-muted)' }}>
        Model
        <select
          aria-label="OpenCode model"
          className="max-w-[240px] rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
          value={model}
          disabled={disabled}
          onChange={(event) => void handleModelChange(event.target.value)}
        >
          <option value="">Default</option>
          {models.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.providerID})
            </option>
          ))}
        </select>
      </label>
      {variants.length > 0 && (
        <label className="flex items-center gap-1" style={{ color: 'var(--ink-muted)' }}>
          Variant
          <select
            aria-label="OpenCode variant"
            className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
            value={variant}
            disabled={disabled}
            onChange={(event) => void handleVariantChange(event.target.value)}
          >
            <option value="">Default</option>
            {variants.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
      )}
      <select
        aria-label="Run OpenCode command"
        className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
        value=""
        disabled={disabled || commands.length === 0}
        onChange={(event) => {
          if (event.target.value) onCommandSelected(event.target.value)
        }}
      >
        <option value="">Command…</option>
        {commands.map((command) => (
          <option key={command.name} value={command.name}>
            /{command.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Use OpenCode skill"
        className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
        value=""
        disabled={disabled || skills.length === 0}
        onChange={(event) => {
          if (event.target.value) onRunSkill(event.target.value)
        }}
      >
        <option value="">Skill…</option>
        {skills.map((skill) => (
          <option key={skill.id} value={skill.id}>
            {skill.name}
          </option>
        ))}
      </select>
      {error && (
        <span role="alert" style={{ color: 'var(--accent)' }}>
          {error}
        </span>
      )}
    </div>
  )
}

/** Slim header: project / thread title left, copy-whole-chat right. */
function ChatHeader({
  title,
  projectName,
  messages,
}: {
  title: string
  projectName?: string
  messages: UseChatResult['messages']
}) {
  const { copy, copied } = useCopy()

  async function copyChat() {
    const transcript = messages
      .map((m) => `**${m.role === 'user' ? 'You' : 'Assistant'}:**\n${m.content}`)
      .join('\n\n')
    await copy(transcript)
  }

  return (
    <div className="chat-header" data-testid="chat-header">
      <div className="flex min-w-0 items-center gap-[var(--space-1)]">
        {projectName && (
          <>
            <span
              className="truncate text-xs"
              style={{ color: 'var(--ink-muted)' }}
            >
              {projectName}
            </span>
            <span aria-hidden="true" style={{ color: 'var(--ink-faint)' }}>
              /
            </span>
          </>
        )}
        <h1 className="truncate text-sm font-medium" style={{ color: 'var(--ink)' }}>
          {title}
        </h1>
      </div>
      <button
        type="button"
        className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
        onClick={() => void copyChat()}
      >
        {copied ? 'Copied!' : '📋 Copy chat'}
      </button>
    </div>
  )
}

