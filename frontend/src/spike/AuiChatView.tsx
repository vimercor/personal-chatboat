import { useRef } from 'react'
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePartPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from '@assistant-ui/react'
import type { AppendMessage, ThreadMessageLike } from '@assistant-ui/react'
import type { UseChatResult } from '../hooks/useChat'
import { ChatHeader } from '../components/ChatView'
import { projectToParts } from './projectToParts'
import {
  FormRenderer,
  PermissionRenderer,
  ToolCallRenderer,
} from './toolRenderers'

export interface AuiChatViewProps {
  threadId: number
  chat?: UseChatResult
  agentName?: string
  onForkThread?: (messageId: number) => void | Promise<void>
  onReply?: (content: string) => void
  onDeleteMessage?: (messageId: number) => void | Promise<void>
  threadTitle?: string
  projectName?: string
  projectPath?: string
  onHome?: () => void
  onSelectProject?: () => void
  onRenameTitle?: (title: string) => void | Promise<void>
  onRenameProject?: (name: string) => void | Promise<void>
  engine?: 'openrouter' | 'opencode'
  editorOpen?: boolean
  onToggleEditor?: () => void
  paneMenu?: React.ReactNode
  /**
   * Render the assistant-ui composer inside the thread. App hosts its own
   * richer Composer (slash commands, agent picker, drafts) below the chat, so
   * it turns this off to avoid two inputs.
   */
  showComposer?: boolean
}

/** Flatten the text parts of an assistant-ui append message into one string. */
function textFromContent(parts: AppendMessage['content']): string {
  const texts: string[] = []
  for (const part of parts) {
    if (part.type === 'text') texts.push(part.text)
  }
  return texts.join('\n')
}

export function AuiChatView({
  chat,
  agentName,
  threadTitle,
  projectName,
  projectPath,
  onHome,
  onSelectProject,
  onRenameTitle,
  onRenameProject,
  editorOpen,
  onToggleEditor,
  paneMenu,
  showComposer = true,
}: AuiChatViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  // Recompute every render from the current useChat snapshot: the adapter
  // below must never hold a stale message list (see Review Focus).
  const projection = chat
    ? projectToParts(chat)
    : { messages: [] as ThreadMessageLike[], isRunning: false }

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: projection.messages,
    isRunning: projection.isRunning,
    convertMessage: (message) => message,
    async onNew(message) {
      if (!chat) return
      await chat.send(textFromContent(message.content))
    },
    async onEdit(message) {
      if (!chat) return
      const id = Number(message.sourceId)
      if (Number.isFinite(id)) {
        await chat.editMessage(id, textFromContent(message.content))
      }
    },
    async onReload(parentId) {
      if (!chat) return
      const id = parentId != null ? Number(parentId) : NaN
      if (Number.isFinite(id)) {
        await chat.redoMessage(id)
        return
      }
      const last = [...chat.messages].reverse().find((m) => m.role === 'assistant')
      if (last) await chat.redoMessage(last.id)
    },
    async onCancel() {
      chat?.abort()
    },
  })

  if (!chat) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center">
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          Select a thread to start chatting
        </p>
      </div>
    )
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {(threadTitle !== undefined ||
        onToggleEditor !== undefined ||
        paneMenu !== undefined) && (
        <header
          className="shrink-0 bg-[var(--bg)]"
          data-testid="chat-persistent-header"
        >
          <div className="mx-auto w-full max-w-[945px] px-[var(--space-6)] pt-[var(--space-4)] pb-[var(--space-3)] max-md:px-[var(--space-3)] max-md:pt-[var(--space-12)]">
            <ChatHeader
              title={threadTitle ?? ''}
              projectName={projectName}
              projectPath={projectPath}
              onHome={onHome}
              onSelectProject={onSelectProject}
              onRenameTitle={onRenameTitle}
              onRenameProject={onRenameProject}
              messages={chat.messages}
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
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto"
        style={{ backgroundColor: 'var(--bg)' }}
      >
        <div className="mx-auto flex w-full min-w-0 max-w-[945px] flex-col px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)]">
          <AssistantRuntimeProvider runtime={runtime}>
            <ThreadPrimitive.Root
              style={{ flex: 1, display: 'flex', flexDirection: 'column' }}
            >
              <ThreadPrimitive.Viewport style={{ flex: 1, overflowY: 'auto' }}>
                <ThreadPrimitive.Messages>
                  {({ message }) => (
                    <MessagePrimitive.Root
                      key={message.id}
                      style={{ margin: '12px 0' }}
                    >
                      <div style={{ opacity: 0.6, fontSize: 12 }}>
                        {message.role === 'assistant' ? (agentName ?? 'Assistant') : 'You'}
                      </div>
                      <MessagePrimitive.Parts
                        components={{
                          Text: MessagePartPrimitive.Text,
                          tools: { Override: ToolCallRenderer },
                        }}
                      />
                    </MessagePrimitive.Root>
                  )}
                </ThreadPrimitive.Messages>
              </ThreadPrimitive.Viewport>
              {showComposer && (
                <ComposerPrimitive.Root
                  style={{ marginTop: 12, display: 'flex', gap: 8 }}
                >
                  <ComposerPrimitive.Input
                    placeholder="Type a message…"
                    style={{ flex: 1, padding: 8 }}
                  />
                  <ComposerPrimitive.Send>Send</ComposerPrimitive.Send>
                </ComposerPrimitive.Root>
              )}
            </ThreadPrimitive.Root>
          </AssistantRuntimeProvider>
        </div>
      </div>
      <div className="mx-auto w-full min-w-0 max-w-[945px] shrink-0">
        <FormRenderer
          forms={chat.forms}
          onSubmit={(id, answer) => void chat.replyForm(id, answer)}
          onCancel={(id) => void chat.cancelForm(id)}
        />
        <PermissionRenderer
          permissions={chat.permissions}
          onReply={(id, decision) => void chat.replyPermission(id, decision)}
        />
      </div>
    </div>
  )
}
