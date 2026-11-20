/** App wiring: sidebar + chat view + composer, threads/agents state, modals. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  createAgent,
  deleteAgent,
  listAgents,
  updateAgent,
} from './api/agents'
import { createThread, deleteThread, forkThread, listThreads, renameThread } from './api/threads'
import { createOpenCodeThread, forkOpenCode } from './api/opencode'
import type { OpenCodeThreadInput } from './api/opencode'
import { deleteMessage } from './api/chat'
import { useChat } from './hooks/useChat'
import { AgentModal } from './components/AgentModal'
import { ChatView } from './components/ChatView'
import { Composer } from './components/Composer'
import { OpenCodeThreadModal } from './components/OpenCodeThreadModal'
import { Sidebar } from './components/Sidebar'
import type { Agent, Thread } from './types'

/** Open agent modal: `agent` is the agent to edit, or null to create one. */
interface ModalState {
  agent: Agent | null
}

export default function App() {
  const [agents, setAgents] = useState<Agent[]>([])
  const [threads, setThreads] = useState<Thread[]>([])
  const [activeThreadId, setActiveThreadId] = useState<number | null>(null)
  const [modal, setModal] = useState<ModalState | null>(null)
  const [openCodeModal, setOpenCodeModal] = useState(false)
  const [draft, setDraft] = useState('')

  // useChat needs a numeric thread id; 0 is a safe "no thread" sentinel that
  // merely fails its initial message fetch (caught inside the hook).
  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [activeThreadId, threads],
  )
  const engine = activeThread?.engine ?? 'openrouter'
  const chat = useChat(activeThreadId ?? 0, engine)
  const activeAgent = useMemo(
    () =>
      activeThread
        ? (agents.find((a) => a.id === activeThread.agent_id) ?? null)
        : null,
    [activeThread, agents],
  )

  const refreshAgents = useCallback(async () => {
    try {
      setAgents(await listAgents())
    } catch {
      // Kept empty on failure; the UI degrades gracefully.
    }
  }, [])

  const refreshThreads = useCallback(async () => {
    try {
      setThreads(await listThreads())
    } catch {
      // Kept empty on failure; the UI degrades gracefully.
    }
  }, [])

  // Initial load: agents + threads; select the newest thread if any exist.
  useEffect(() => {
    void (async () => {
      try {
        const [fetchedAgents, fetchedThreads] = await Promise.all([
          listAgents(),
          listThreads(),
        ])
        setAgents(fetchedAgents)
        setThreads(fetchedThreads)
        // list_threads is oldest-first; the newest thread is the last one.
        if (fetchedThreads.length > 0) {
          setActiveThreadId(fetchedThreads[fetchedThreads.length - 1].id)
        }
      } catch {
        // Empty state stays visible; the sidebar refreshes on next action.
      }
    })()
  }, [])

  const handleNewThread = useCallback(
    async (agent?: Agent) => {
      const chosen = agent ?? agents[0]
      if (!chosen) return // No agents yet — create one via the sidebar first.
      try {
        const thread = await createThread(chosen.id)
        await refreshThreads()
        setActiveThreadId(thread.id)
      } catch {
        // Thread creation failed; keep the current view.
      }
    },
    [agents, refreshThreads],
  )

  const handleCreateOpenCodeThread = useCallback(
    async (input: OpenCodeThreadInput) => {
      const thread = await createOpenCodeThread(input)
      await refreshThreads()
      setActiveThreadId(thread.id)
    },
    [refreshThreads],
  )

  const handleSelectThread = useCallback((threadId: number) => {
    setActiveThreadId(threadId)
  }, [])

  const handleAbort = useCallback(() => {
    chat.abort()
  }, [chat])

  const handleSend = useCallback(
    (text: string) => {
      if (activeThreadId === null) return
      void chat.send(text)
    },
    [activeThreadId, chat],
  )

  const handleSaveAgent = useCallback(
    async (input: {
      name: string
      system_prompt: string
      model: string
      temperature: number
    }) => {
      if (modal?.agent) {
        await updateAgent(modal.agent.id, input)
      } else {
        await createAgent(input)
      }
      await refreshAgents()
    },
    [modal, refreshAgents],
  )

  const handleDeleteAgent = useCallback(async () => {
    if (!modal?.agent) return
    await deleteAgent(modal.agent.id)
    await Promise.all([refreshAgents(), refreshThreads()])
  }, [modal, refreshAgents, refreshThreads])

  const handleRenameThread = useCallback(
    async (threadId: number, title: string) => {
      await renameThread(threadId, title)
      setThreads(await listThreads())
    },
    [],
  )

  const handleDeleteThread = useCallback(
    async (threadId: number) => {
      await deleteThread(threadId)
      const remaining = await listThreads()
      setThreads(remaining)
      if (activeThreadId === threadId) {
        // Select the next remaining thread, or clear to the empty state.
        setActiveThreadId(remaining.length > 0 ? remaining[0].id : null)
      }
    },
    [activeThreadId],
  )

  const handleDeleteAgentSidebar = useCallback(async (agent: Agent) => {
    await deleteAgent(agent.id) // 409 (in use) propagates to the sidebar's inline error
    await refreshAgents()
  }, [refreshAgents])

  const handleForkThread = useCallback(
    async (messageId: number) => {
      if (activeThreadId === null) return
      const fork =
        engine === 'opencode'
          ? await forkOpenCode(activeThreadId, messageId)
          : await forkThread(activeThreadId, messageId)
      await chat.load()
      setThreads(await listThreads())
      setActiveThreadId(fork.id)
    },
    [activeThreadId, chat, engine],
  )

  const handleDeleteMessage = useCallback(
    async (messageId: number) => {
      if (activeThreadId === null) return
      await deleteMessage(messageId, activeThreadId)
      await chat.load()
    },
    [activeThreadId, chat],
  )

  // OpenCode threads are owned by a hidden system agent that is filtered from
  // the agent list, so they are ready without a visible agent.
  const chatReady =
    activeThreadId !== null && (engine === 'opencode' || activeAgent !== null)
  const agentName = activeAgent?.name ?? (engine === 'opencode' ? 'OpenCode' : undefined)
  // Responsive sidebar: permanently visible from md up; a slide-in drawer with
  // backdrop below md, toggled from the ☰ button.
  const [sidebarOpen, setSidebarOpen] = useState(false)

  return (
    <div className="flex h-screen">
      {/* Mobile sidebar toggle — hidden from md up. */}
      <button
        type="button"
        aria-label="Toggle sidebar"
        className="fixed top-[var(--space-2)] left-[var(--space-2)] z-50 rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm md:hidden"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
        onClick={() => setSidebarOpen((open) => !open)}
      >
        ☰
      </button>
      {/* Backdrop for the mobile drawer. */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 md:hidden"
          style={{ backgroundColor: 'rgba(0,0,0,0.35)' }}
          onClick={() => setSidebarOpen(false)}
          role="presentation"
        />
      )}
      <div
        className={
          'h-full shrink-0 ' +
          (sidebarOpen
            ? 'fixed inset-y-0 left-0 z-40 shadow-lg md:static md:shadow-none'
            : 'hidden md:block')
        }
      >
        <Sidebar
          threads={threads}
          activeThreadId={activeThreadId}
          agents={agents}
          onSelectThread={(threadId) => {
            handleSelectThread(threadId)
            setSidebarOpen(false)
          }}
          onNewThread={(agent) => {
            void handleNewThread(agent)
            setSidebarOpen(false)
          }}
          onNewOpenCodeThread={() => {
            setOpenCodeModal(true)
            setSidebarOpen(false)
          }}
          onNewAgent={() => setModal({ agent: null })}
          onEditAgent={(agent) => setModal({ agent })}
          onRenameThread={handleRenameThread}
          onDeleteThread={handleDeleteThread}
          onDeleteAgent={handleDeleteAgentSidebar}
        />
      </div>
      <div className="flex flex-1 flex-col">
        {activeThreadId !== null ? (
          <ChatView
            threadId={activeThreadId}
            chat={chat}
            onForkThread={handleForkThread}
            onReply={setDraft}
            onDeleteMessage={handleDeleteMessage}
            agentName={agentName}
            threadTitle={activeThread?.title}
            engine={engine}
          />
        ) : (
          <main className="flex flex-1 items-center justify-center bg-[var(--bg)]">
            <p style={{ color: 'var(--ink-faint)' }}>
              Start a new thread to begin chatting
            </p>
          </main>
        )}
        {/* Stop affordance: visible only while a stream is in flight. */}
        {chat.isStreaming && (
          <div className="mx-auto flex w-full max-w-[945px] justify-end px-[var(--space-3)] pt-[var(--space-2)]">
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
              style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
              onClick={handleAbort}
            >
              Stop
            </button>
          </div>
        )}
        <div className="mx-auto w-full max-w-[945px]">
          <Composer
            draft={draft}
            onDraftChange={setDraft}
            onSend={handleSend}
            agent={activeAgent}
            onAgentClick={(agent) => void handleNewThread(agent)}
            disabled={!chatReady || chat.isStreaming}
          />
        </div>
      </div>
      {modal && (
        <AgentModal
          agent={modal.agent}
          onSave={handleSaveAgent}
          onDelete={handleDeleteAgent}
          onClose={() => setModal(null)}
        />
      )}
      {openCodeModal && (
        <OpenCodeThreadModal
          onCreate={handleCreateOpenCodeThread}
          onClose={() => setOpenCodeModal(false)}
        />
      )}
    </div>
  )
}
