/** Conversation column: loads the thread's messages and streams new turns. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useCopy } from '../hooks/useCopy'
import { useChat } from '../hooks/useChat'
import type { UseChatResult } from '../hooks/useChat'
import {
  getOpenCodeConfig,
  getOpenCodeModels,
  getOpenCodeSession,
  switchOpenCodeAgent,
  switchOpenCodeModel,
} from '../api/opencode'
import type { OpenCodeModel } from '../api/opencode'
import { ChevronDownIcon } from './icons'
import type { Compaction, Message, Usage } from '../types'
import { MessageRow } from './MessageRow'
import { ThinkingBlock } from './ThinkingBlock'
import { Breadcrumb, type BreadcrumbItem } from './Breadcrumb'
import { useInlineEdit } from '../hooks/useInlineEdit'
import { prefersReducedMotion } from '../lib/reducedMotion'
import { formatRelativeTime } from '../lib/dates'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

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
  /** Project path exposed on the breadcrumb crumb when available. */
  projectPath?: string
  /** Navigates back to Home from the conversation breadcrumb. */
  onHome?: () => void
  /** Navigates to the owning project's Home view. */
  onSelectProject?: () => void
  /** Renames the current thread title; enables the header pencil. */
  onRenameTitle?: (title: string) => void | Promise<void>
  /** Renames the project's display label; enables the project pencil. */
  onRenameProject?: (name: string) => void | Promise<void>
  /** Which backend answers this thread; OpenCode hides local edit actions. */
  engine?: 'openrouter' | 'opencode'
  /** Whether the code pane is open; reflected by the Editor toggle. */
  editorOpen?: boolean
  /** Toggles the code pane; omitted for local chats. */
  onToggleEditor?: () => void
  /** Pane reorder menu rendered beside the header actions. */
  paneMenu?: ReactNode
}

export function ChatView({
  threadId,
  chat,
  onForkThread,
  onReply,
  agentName,
  threadTitle,
  projectName,
  projectPath,
  onHome,
  onSelectProject,
  onRenameTitle,
  onRenameProject,
  engine,
  editorOpen,
  onToggleEditor,
  paneMenu,
}: ChatViewProps) {
  const owned = useChat(threadId, engine)
  const {
    messages,
    reasoning,
    usage,
    redoMessage,
    editMessage,
    deleteMessage,
    isStreaming,
    error,
    compaction,
    compactionDraft,
  } = chat ?? owned
  // OpenCode sessions are managed server-side; message edits/reverts go through
  // the OpenCode revert API rather than local row manipulation.
  const isOpenCode = engine === 'opencode'
  const scrollRef = useRef<HTMLDivElement>(null)
  const [isNearBottom, setIsNearBottom] = useState(true)
  const isNearBottomRef = useRef(true)
  const [announcement, setAnnouncement] = useState('')
  const wasStreaming = useRef(false)

  useEffect(() => {
    isNearBottomRef.current = isNearBottom
  }, [isNearBottom])

  useEffect(() => {
    if (isStreaming) {
      wasStreaming.current = true
      setAnnouncement('Assistant is responding')
      return
    }
    if (!wasStreaming.current) return
    wasStreaming.current = false
    if (error) {
      setAnnouncement('Response failed')
    } else {
      const last = messages[messages.length - 1]
      setAnnouncement(
        last?.status === 'interrupted' ? 'Response stopped' : 'Response complete',
      )
    }
  }, [isStreaming, error, messages])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => {
      setIsNearBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= 80)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el || !isNearBottom) return
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      })
    }
  }, [messages, isNearBottom])

  // A window resize changes how many lines fit; stay pinned to the latest
  // message only when the reader was already at the bottom.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!isNearBottomRef.current) return
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ top: el.scrollHeight, behavior: 'auto' })
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  function jumpToLatest() {
    const el = scrollRef.current
    if (!el) return
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      })
    }
    setIsNearBottom(true)
  }

  // Any user message is editable: the backend drops it and everything after
  // it, then re-runs with the new text. Rows before the last one warn first.
  let lastUserIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIndex = i
      break
    }
  }

  // Briefings sit outside the turn grouping, so they never count as the last
  // row for redo: the assistant reply after one is still redoable.
  let lastMessageIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'context') {
      lastMessageIndex = i
      break
    }
  }

  // The reasoning belongs to the turn's reply: show it just above that reply
  // while there is one, otherwise directly under the question being answered.
  const firstAssistantAfterLastUser = messages.findIndex(
    (message, index) => index > lastUserIndex && message.role === 'assistant',
  )
  const thinkingBeforeIndex = firstAssistantAfterLastUser
  const thinkingAfterIndex = firstAssistantAfterLastUser === -1 ? lastUserIndex : -1

  const compactionIndex =
    compaction && compaction.created_at
      ? messages.findIndex(
          (m) => new Date(m.created_at).getTime() > new Date(compaction.created_at).getTime(),
        )
      : -1
  const compactionAtEnd = compaction != null && compactionIndex === -1

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      {(threadTitle !== undefined ||
        onToggleEditor !== undefined ||
        paneMenu !== undefined) && (
        <header
          className="shrink-0 bg-[var(--bg)]"
          data-testid="chat-persistent-header"
        >
          <div className="mx-auto min-h-14 w-full max-w-[945px] px-[var(--space-6)] pt-[var(--space-4)] pb-[var(--space-3)] max-md:px-[var(--space-3)] max-md:pt-[var(--space-12)]">
            <ChatHeader
              title={threadTitle ?? ''}
              projectName={projectName}
              projectPath={projectPath}
              onHome={onHome}
              onSelectProject={onSelectProject}
              onRenameTitle={onRenameTitle}
              onRenameProject={onRenameProject}
              messages={messages}
              editorOpen={editorOpen}
              onToggleEditor={onToggleEditor}
              paneMenu={paneMenu}
            />
          </div>
        </header>
      )}
      <div
        ref={scrollRef}
        data-testid="chat-scroll"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-[var(--bg)]"
      >
        <div className="mx-auto flex w-full min-w-0 max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)]">
        {messages.map((message, index) => {
          // A briefing is a context artifact, not a turn: it renders muted and
          // outside the divider/redo/edit logic entirely.
          if (message.role === 'context') {
            return <BriefingRow key={message.id} content={message.content} />
          }
          const isLast = index === lastMessageIndex
          // Turn divider before each new question (except the first), like
          // desktop chat apps. A briefing before the first question is not an
          // earlier turn, so it must not open a phantom one.
          const hasEarlierMessage = messages
            .slice(0, index)
            .some((earlier) => earlier.role !== 'context')
          const showTurnDivider = message.role === 'user' && hasEarlierMessage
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
              {index === compactionIndex && compaction && <CompactionBlock compaction={compaction} />}
              {index === thinkingBeforeIndex && (
                <ThinkingBlock text={reasoning} streaming={isStreaming} />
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
              {index === thinkingAfterIndex && (
                <ThinkingBlock text={reasoning} streaming={isStreaming} />
              )}
            </div>
          )
        })}
        {compactionAtEnd && compaction && <CompactionBlock compaction={compaction} />}
        {compactionDraft.running && (
          <div
            data-testid="compaction-live"
            role="status"
            className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-3)] text-sm"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
          >
            Compacting conversation…
            {compactionDraft.text && (
              <p className="mt-[var(--space-2)] whitespace-pre-wrap" style={{ color: 'var(--ink-muted)' }}>
                {compactionDraft.text}
              </p>
            )}
          </div>
        )}
        {isOpenCode && usage && <UsageLine usage={usage} />}
        {error && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-[var(--edge)] bg-[var(--accent-soft)] px-[var(--space-3)] py-[var(--space-2)] text-sm text-[var(--accent)]"
          >
            {error}
          </div>
        )}
        </div>
      </div>
      {!isNearBottom && (
        <button
          type="button"
          aria-label="Jump to latest message"
          className="absolute right-[var(--space-4)] bottom-[var(--space-4)] z-10 rounded-[var(--radius-lg)] border px-[var(--space-3)] py-[var(--space-1)] text-xs"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--surface)',
            color: 'var(--ink)',
            boxShadow: '0 4px 12px var(--shadow)',
          }}
          onClick={jumpToLatest}
        >
          ↓ Jump to latest
        </button>
      )}
    </div>
  )
}

/** Copy-action label for each role; a briefing is never called "Assistant". */
function copyLabel(role: Message['role']): string {
  if (role === 'user') return 'You'
  if (role === 'context') return 'Briefing (auto)'
  return 'Assistant'
}

/** Muted, non-interactive block for the stored session briefing. */
function BriefingRow({ content }: { content: string }) {
  return (
    <div
      data-testid="briefing-block"
      data-role="context"
      className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-2)] text-sm"
      style={{
        borderColor: 'var(--edge)',
        backgroundColor: 'var(--surface)',
        color: 'var(--ink-muted)',
      }}
    >
      <span className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>
        Briefing (auto)
      </span>
      <p className="mt-[var(--space-1)] whitespace-pre-wrap">{content}</p>
    </div>
  )
}

/** Compact cost/token line for the latest OpenCode run. */
export function UsageLine({ usage }: { usage: Usage }) {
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

interface PillMenuOption {
  value: string
  label: string
  selected: boolean
}

interface PillMenuGroup {
  label?: string
  options: PillMenuOption[]
}

/**
 * Pill trigger plus listbox menu used by the OpenCode agent, model and effort
 * pickers. Closes on Escape and on clicks outside its root.
 */
function PillMenu({
  label,
  text,
  disabled,
  groups,
  onSelect,
}: {
  label: string
  text: string
  disabled: boolean
  groups: PillMenuGroup[]
  onSelect: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const baseId = useId()

  useEffect(() => {
    if (!open) return
    function onOutside(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        className="inline-flex max-w-[240px] items-center gap-[var(--space-1)] rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
        style={{
          borderColor: 'var(--edge)',
          backgroundColor: 'var(--surface)',
          color: 'var(--ink-muted)',
        }}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="truncate">{text}</span>
        <ChevronDownIcon className="h-3 w-3" />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={label}
          className="absolute bottom-full left-0 z-20 mb-[var(--space-1)] max-h-[280px] min-w-[12rem] overflow-y-auto rounded-[var(--radius-md)] border p-[var(--space-1)] shadow-lg"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--surface)',
            boxShadow: '0 8px 24px var(--shadow)',
          }}
        >
          {groups.map((group, groupIndex) => {
            const headingId = group.label ? `${baseId}-group-${groupIndex}` : undefined
            const options = group.options.map((option) => (
              <button
                key={option.value || '__default'}
                type="button"
                role="option"
                aria-selected={option.selected}
                className="flex w-full items-center justify-between gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                style={{
                  backgroundColor: option.selected ? 'var(--accent-soft)' : 'transparent',
                  color: option.selected ? 'var(--accent)' : 'var(--ink)',
                }}
                onClick={() => {
                  setOpen(false)
                  onSelect(option.value)
                }}
              >
                <span className="truncate">{option.label}</span>
                {option.selected && (
                  <span aria-hidden="true" style={{ color: 'var(--accent)' }}>
                    ✓
                  </span>
                )}
              </button>
            ))
            if (!group.label) {
              return <div key={`ungrouped-${groupIndex}`}>{options}</div>
            }
            return (
              <div
                key={group.label}
                role="group"
                aria-labelledby={headingId}
                className="mb-[var(--space-1)] last:mb-0"
              >
                <div
                  id={headingId}
                  role="heading"
                  aria-level={3}
                  className="section-label px-[var(--space-2)] py-[var(--space-1)]"
                  style={{ color: 'var(--ink-faint)' }}
                >
                  {group.label}
                </div>
                {options}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** OpenCode-only controls: agent, model, and effort pill menus. */
export function OpenCodeControls({
  threadId,
  disabled,
  onAgentChange,
  onModelWindowChange,
}: {
  threadId: number
  disabled: boolean
  /** Reports the session's live agent after load and successful switches. */
  onAgentChange?: (agent: string) => void
  /** Reports the active model's context window after load and switches. */
  onModelWindowChange?: (contextWindow: number | null) => void
}) {
  const [models, setModels] = useState<OpenCodeModel[]>([])
  const [agents, setAgents] = useState<string[]>([])
  const [agent, setAgent] = useState('')
  const [model, setModel] = useState('')
  const [variant, setVariant] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      getOpenCodeModels(),
      getOpenCodeSession(threadId),
      getOpenCodeConfig(),
    ])
      .then(([modelList, session, config]) => {
        if (cancelled) return
        setModels(modelList.models)
        setAgents(config.agents)
        setAgent(session.agent)
        const [base, selectedVariant = ''] = (session.model ?? '').split('#')
        setModel(base)
        setVariant(selectedVariant)
        onAgentChange?.(session.agent)
        onModelWindowChange?.(
          modelList.models.find((item) => item.id === base)?.contextWindow ?? null,
        )
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'OpenCode controls unavailable')
        }
      })
    return () => {
      cancelled = true
    }
  }, [threadId, onAgentChange, onModelWindowChange])

  const selectedModel = models.find((item) => item.id === model)
  const variants = selectedModel?.variants ?? []

  const agentOptions = agents.length === 0 && agent ? [agent] : agents
  const agentGroups: PillMenuGroup[] = [
    {
      options: agentOptions.map((name) => ({
        value: name,
        label: name,
        selected: name === agent,
      })),
    },
  ]

  const byProvider = new Map<string, OpenCodeModel[]>()
  for (const item of models) {
    const list = byProvider.get(item.providerID) ?? []
    list.push(item)
    byProvider.set(item.providerID, list)
  }
  const modelGroups: PillMenuGroup[] = [
    { options: [{ value: '', label: 'Default', selected: model === '' }] },
    ...Array.from(byProvider, ([providerID, items]) => ({
      label: providerID,
      options: items.map((item) => ({
        value: item.id,
        label: item.name,
        selected: item.id === model,
      })),
    })),
  ]

  const variantGroups: PillMenuGroup[] = [
    {
      label: 'Effort',
      options: [
        { value: '', label: 'Default', selected: variant === '' },
        ...variants.map((id) => ({
          value: id,
          label: id,
          selected: variant === id,
        })),
      ],
    },
  ]

  async function handleModelChange(next: string) {
    const previousModel = model
    const previousVariant = variant
    setModel(next)
    setVariant('')
    setError(null)
    try {
      await switchOpenCodeModel(threadId, next)
      onModelWindowChange?.(
        models.find((item) => item.id === next)?.contextWindow ?? null,
      )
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
      onModelWindowChange?.(
        models.find((item) => item.id === base)?.contextWindow ?? null,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh session')
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-[var(--space-2)] text-xs">
      <PillMenu
        label="OpenCode agent"
        text={agent || 'Agent'}
        disabled={disabled}
        groups={agentGroups}
        onSelect={(next) => void handleAgentChange(next)}
      />
      <PillMenu
        label="OpenCode model"
        text={selectedModel?.name ?? (model || 'Default')}
        disabled={disabled}
        groups={modelGroups}
        onSelect={(next) => void handleModelChange(next)}
      />
      {variants.length > 0 && (
        <PillMenu
          label="OpenCode variant"
          text={variant || 'Default'}
          disabled={disabled}
          groups={variantGroups}
          onSelect={(next) => void handleVariantChange(next)}
        />
      )}
      {error && (
        <span role="alert" style={{ color: 'var(--accent)' }}>
          {error}
        </span>
      )}
    </div>
  )
}

/** Persistent header: breadcrumb trail left, pane actions and copy-chat right. */
export function ChatHeader({
  title,
  projectName,
  projectPath,
  onHome,
  onSelectProject,
  onRenameTitle,
  onRenameProject,
  messages,
  editorOpen,
  onToggleEditor,
  paneMenu,
}: {
  title: string
  projectName?: string
  projectPath?: string
  onHome?: () => void
  onSelectProject?: () => void
  onRenameTitle?: (title: string) => void | Promise<void>
  onRenameProject?: (name: string) => void | Promise<void>
  messages: UseChatResult['messages']
  editorOpen?: boolean
  onToggleEditor?: () => void
  paneMenu?: ReactNode
}) {
  const { copy, copied } = useCopy()

  async function copyChat() {
    const transcript = messages
      .map((m) => `**${copyLabel(m.role)}:**\n${m.content}`)
      .join('\n\n')
    await copy(transcript)
  }

  const items: BreadcrumbItem[] = [{ label: 'Home', onClick: onHome }]
  items.push({ label: title, onRename: onRenameTitle })

  return (
    <div className="chat-header" data-testid="chat-header">
      <div className="flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
        <Breadcrumb items={items} />
        {projectName && (
          <>
            <span aria-hidden="true" style={{ color: 'var(--ink-faint)' }}>·</span>
            <ProjectContext
              name={projectName}
              path={projectPath}
              onSelect={onSelectProject}
              onRename={onRenameProject}
            />
          </>
        )}
      </div>
      <div className="flex flex-none items-center gap-[var(--space-2)]">
        {onToggleEditor && (
          <button
            type="button"
            aria-pressed={editorOpen}
            className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
            onClick={onToggleEditor}
          >
            Editor
          </button>
        )}
        {paneMenu}
        <button
          type="button"
          className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
          onClick={() => void copyChat()}
        >
          {copied ? 'Copied!' : '📋 Copy chat'}
        </button>
      </div>
    </div>
  )
}

/** Project label and real path beside the title; the pencil renames the label. */
function ProjectContext({
  name,
  path,
  onSelect,
  onRename,
}: {
  name: string
  path?: string
  onSelect?: () => void
  onRename?: (next: string) => void | Promise<void>
}) {
  const edit = useInlineEdit(name, onRename)

  if (edit.editing) {
    return (
      <div className="flex min-w-0 flex-col" data-testid="project-context">
        <input
          aria-label="Rename project"
          className="w-full min-w-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--bg)',
            color: 'var(--ink)',
          }}
          value={edit.draft}
          autoFocus
          onChange={(event) => edit.change(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void edit.commit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              edit.cancel()
            }
          }}
          onBlur={() => void edit.commit()}
        />
        {edit.error && (
          <span role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
            {edit.error}
          </span>
        )}
      </div>
    )
  }

  return (
    <div
      data-testid="project-context"
      className="flex min-w-0 items-center gap-[var(--space-1)]"
    >
      <button
        type="button"
        className="min-w-0 truncate text-sm"
        style={{ color: 'var(--ink-muted)' }}
        title={path}
        onClick={onSelect}
      >
        {name}
        {path && (
          <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>
            {' '}({path})
          </span>
        )}
      </button>
      {onRename && (
        <button
          type="button"
          aria-label="Rename project"
          title="Rename project"
          className="shrink-0 rounded-[var(--radius-sm)] px-[var(--space-1)] leading-none text-sm"
          style={{ color: 'var(--ink-faint)' }}
          onClick={edit.start}
        >
          ✎
        </button>
      )}
    </div>
  )
}

/** Summary and the verbatim recent conversation OpenCode kept beside it. */
export function CompactionBlock({ compaction }: { compaction: Compaction }) {
  const when = formatRelativeTime(compaction.created_at)
  const before =
    typeof compaction.before_tokens === 'number'
      ? `${compaction.before_tokens.toLocaleString()} tokens`
      : null
  const header = ['Context compacted', when, before].filter(Boolean).join(' · ')
  return (
    <details
      data-testid="compaction-block"
      className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
    >
      <summary className="cursor-pointer" style={{ color: 'var(--ink-muted)' }}>
        {header}
      </summary>
      <section className="mt-[var(--space-2)]">
        <h3 className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>Summary</h3>
        <div className="markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{compaction.summary}</ReactMarkdown>
        </div>
      </section>
      {compaction.retained && (
        <section className="mt-[var(--space-2)]">
          <h3 className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>
            Kept recent · {compaction.retained.length.toLocaleString()} chars
          </h3>
          <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-2)] text-xs"
            style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}>
            {compaction.retained}
          </pre>
        </section>
      )}
    </details>
  )
}

