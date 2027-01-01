/** App shell: project rail, home/settings/session views, and modals. */
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  createAgent,
  deleteAgent,
  listAgents,
  updateAgent,
} from './api/agents'
import {
  createThread,
  deleteThread,
  forkThread,
  listThreads,
  moveThread,
  renameThread,
} from './api/threads'
import {
  createFolder,
  deleteFolder,
  listFolders,
  updateFolder,
} from './api/folders'
import { createOpenCodeThread, forkOpenCode, getOpenCodeCommands, getOpenCodeConfig, getOpenCodeSession, getOpenCodeSkills, parseCommandDraft, parseSkillDraft, searchWorkspaceFiles } from './api/opencode'
import type { OpenCodeCommand, OpenCodeConfig, OpenCodeSkill, OpenCodeThreadInput } from './api/opencode'
import { addProject, deleteProject, listProjects, renameProject, touchProject } from './api/projects'
import { getTheme, updateTheme } from './api/settings'
import { abortRun } from './api/runs'
import {
  deleteMemoryEntry,
  getThreadMemory,
  type MemoryEntry,
} from './api/memory'
import {
  applyTheme,
  isThemeId,
  readCachedTheme,
  type ThemeId,
} from './lib/themes'
import { dropThreadBuffers, hasDirtyBuffers } from './lib/editBuffers'
import { documentTitle } from './lib/documentTitle'
import { readDrafts, setDraft, type DraftMap } from './lib/drafts'
import { appendInputHistory, readInputHistory } from './lib/inputHistory'
import {
  applyFontSize,
  readFontSize,
  type FontSize,
} from './lib/fontSize'
import {
  readSidebarCollapsed,
  writeSidebarCollapsed,
} from './lib/layoutPrefs'
import { pushRecent, readRecent, writeRecent } from './lib/recentThreads'
import { useActiveRuns } from './hooks/useActiveRuns'
import { usePersistedDrafts } from './hooks/usePersistedDrafts'
import { useChat } from './hooks/useChat'
import { useFollowUps } from './hooks/useFollowUps'
import { useEscapeStop } from './hooks/useEscapeStop'
import { useShortcuts } from './hooks/useShortcuts'
import { useViewportWidth } from './hooks/useViewportWidth'
import { ShortcutsDialog } from './components/ShortcutsDialog'
import { ActivityDrawer } from './components/ActivityDrawer'
import { MemoryChips } from './components/MemoryChips'
import { AgentModal } from './components/AgentModal'
import { AppRail } from './components/AppRail'
import { RunInbox } from './components/RunInbox'
import { Breadcrumb } from './components/Breadcrumb'
import type { OpenFileRequest } from './components/CodePane'
import { CommandPalette, type PaletteAction, type PaletteActionId } from './components/CommandPalette'
import { ChatView, OpenCodeControls } from './components/ChatView'
import { AuiChatView } from './spike/AuiChatView'
import { Composer, type SlashItem } from './components/Composer'
import { PaneMenu } from './components/PaneMenu'
import { PaneResizer } from './components/PaneResizer'
import { PermissionBar } from './components/PermissionBar'
import { FormBar } from './components/FormBar'
import { FolderPicker } from './components/FolderPicker'
import { FollowUpSuggestions } from './components/FollowUpSuggestions'
import { HomeView } from './components/HomeView'
import { PanelLeftIcon } from './components/icons'
import { OpenCodeThreadModal } from './components/OpenCodeThreadModal'
import { SettingsModal } from './components/SettingsModal'
import type { AgentInput } from './components/AgentForm'
import { Toaster } from './components/Toaster'
import {
  clampCodeWidth,
  maxCodeWidthFor,
  movePane as movePaneOrder,
  readPaneLayout,
  writePaneLayout,
  MIN_CHAT_WIDTH,
  RAIL_WIDTH,
  type PaneId,
  type PaneLayout,
} from './lib/paneLayout'
import { currentRunCalls, lastUserTurnKey } from './lib/toolCalls'
import type { Agent, Folder, Project, Thread } from './types'

/** Split the editor (CodeMirror + language packs) out of the entry chunk. */
const CodePane = lazy(() =>
  import('./components/CodePane').then((module) => ({
    default: module.CodePane,
  })),
)

/** Close control for the narrow overlay code pane. */
function OverlayCloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      aria-label="Close code pane"
      title="Close editor"
      className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-sm leading-none"
      style={{ color: 'var(--ink-muted)' }}
      onClick={onClose}
    >
      <span aria-hidden="true">✕</span>
    </button>
  )
}

/**
 * Lightweight Suspense fallback for the lazy code pane. In narrow overlay mode
 * it keeps a close control available while the editor chunk loads.
 */
export function CodePaneLoading({
  isNarrow,
  onClose,
}: {
  isNarrow: boolean
  onClose: () => void
}) {
  return (
    <div
      data-testid="code-pane-loading"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      style={{ backgroundColor: 'var(--bg)', color: 'var(--ink-faint)' }}
    >
      {isNarrow && (
        <header
          className="flex min-h-14 flex-none items-center gap-[var(--space-2)] border-b px-[var(--space-3)] py-[var(--space-2)]"
          style={{ borderColor: 'var(--edge)' }}
        >
          <span className="flex-none text-sm font-medium">Editor</span>
          <div className="ml-auto flex flex-none items-center gap-[var(--space-1)]">
            <OverlayCloseButton onClose={onClose} />
          </div>
        </header>
      )}
      <div
        role="status"
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center text-xs"
      >
        Loading editor…
      </div>
    </div>
  )
}

/** Open agent modal: `agent` is the agent to edit, or null to create one. */
interface ModalState {
  agent: Agent | null
}

type View =
  | { kind: 'home' }
  | { kind: 'help' }
  | { kind: 'session'; threadId: number }

/**
 * Feature flag for the assistant-ui chat. Off by default so the existing
 * ChatView path stays the default and the rollback path; set
 * `VITE_AUI_CHAT=true` to route the session view through assistant-ui.
 */
export const USE_AUI_CHAT = import.meta.env.VITE_AUI_CHAT === 'true'

/**
 * Streaming/Stop wiring for the composer. AUI mode puts Stop in the composer
 * rail; legacy mode keeps its external Stop row and leaves the composer's
 * Send in place (disabled while streaming) so there is only one Stop control.
 */
export function composerStopProps(
  auiEnabled: boolean,
  isStreaming: boolean,
  onStop: () => void,
): { streaming?: boolean; onStop?: () => void } {
  return auiEnabled
    ? { streaming: isStreaming, onStop }
    : { streaming: false, onStop: undefined }
}

/** Append a quoted selection to the draft (prepending if the draft is empty). */
export function applyQuoteDraft(draft: string, quote: string): string {
  const quoted = quote.replace(/\n/g, '\n> ')
  return draft.trim() ? `${draft}\n\n> ${quoted}` : `> ${quoted}`
}

export default function App() {
  const [agents, setAgents] = useState<Agent[]>([])
  const [threads, setThreads] = useState<Thread[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [homeStatus, setHomeStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [folders, setFolders] = useState<Folder[]>([])
  const [folderFilter, setFolderFilter] = useState<number | 'unfiled' | null>(null)
  const [config, setConfig] = useState<OpenCodeConfig | null>(null)
  const [theme, setTheme] = useState<ThemeId>(() => readCachedTheme())
  const [themeError, setThemeError] = useState<string | null>(null)
  const [fontSize, setFontSize] = useState<FontSize>(() => readFontSize())
  const themeRef = useRef<ThemeId>(theme)
  const themeTouchedRef = useRef(false)
  const themeSeqRef = useRef(0)
  const [view, setView] = useState<View>({ kind: 'home' })
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null)
  const [modal, setModal] = useState<ModalState | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [openCodeModal, setOpenCodeModal] = useState(false)
  const [addProjectOpen, setAddProjectOpen] = useState(false)
  const [drafts, setDrafts] = useState<DraftMap>(() => readDrafts())
  const [restoredDraftSnapshot, setRestoredDraftSnapshot] = useState<{
    threadId: number
    text: string
  } | null>(null)
  const draftsRef = useRef(drafts)
  draftsRef.current = drafts
  const [composerFocusRequest, setComposerFocusRequest] = useState(0)
  const [opencodeCommands, setOpencodeCommands] = useState<OpenCodeCommand[]>([])
  const [opencodeSkills, setOpencodeSkills] = useState<OpenCodeSkill[]>([])
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    readSidebarCollapsed(),
  )
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [recentThreadIds, setRecentThreadIds] = useState<number[]>(() =>
    readRecent(),
  )
  const activeThreadId = view.kind === 'session' ? view.threadId : null
  const activeThreadIdRef = useRef(activeThreadId)
  activeThreadIdRef.current = activeThreadId
  const [memoryEntries, setMemoryEntries] = useState<MemoryEntry[]>([])
  const memorySeqRef = useRef(0)
  const [inputHistory, setInputHistory] = useState<string[]>(() =>
    activeThreadId === null ? [] : readInputHistory(activeThreadId),
  )
  useEffect(() => {
    setInputHistory(
      activeThreadId === null ? [] : readInputHistory(activeThreadId),
    )
  }, [activeThreadId])
  const [paneLayout, setPaneLayout] = useState<PaneLayout>(() => readPaneLayout())
  const [openRequest, setOpenRequest] = useState<OpenFileRequest | null>(null)
  const openRequestSeqRef = useRef(0)
  const [codeWorkspace, setCodeWorkspace] = useState<{
    threadId: number
    path: string
  } | null>(null)
  const viewportWidth = useViewportWidth()
  // Below this width the chat and code pane cannot both meet their minimums,
  // so the code pane becomes a fixed drawer instead of a flex column.
  const isNarrow = viewportWidth < 1100

  useEffect(() => {
    writePaneLayout(paneLayout)
  }, [paneLayout])

  const toggleEditor = useCallback(() => {
    setPaneLayout((layout) => ({ ...layout, codeOpen: !layout.codeOpen }))
  }, [])
  const openFile = useCallback(
    (path: string, line?: number) => {
      if (activeThreadId === null) return
      setPaneLayout((layout) => ({ ...layout, codeOpen: true }))
      // Monotonic across requests; the thread id keeps a remount from
      // replaying an old thread's file in the current workspace.
      openRequestSeqRef.current += 1
      setOpenRequest({
        threadId: activeThreadId,
        path,
        line,
        seq: openRequestSeqRef.current,
      })
    },
    [activeThreadId],
  )
  // Requests are one-shot: clear the delivered one so a remount cannot replay
  // it. Keep any request another thread delivered in the meantime.
  const handleOpenRequestHandled = useCallback((seq: number) => {
    setOpenRequest((current) => (current?.seq === seq ? null : current))
  }, [])
  const movePaneById = useCallback((id: PaneId, direction: -1 | 1) => {
    setPaneLayout((layout) => ({
      ...layout,
      order: movePaneOrder(layout.order, id, direction),
    }))
  }, [])
  const changeCodeWidth = useCallback((width: number) => {
    setPaneLayout((layout) => ({ ...layout, codeWidth: width }))
  }, [])
  const resetCodeWidth = useCallback(() => {
    setPaneLayout((layout) => ({ ...layout, codeWidth: 420 }))
  }, [])
  const toggleTree = useCallback(() => {
    setPaneLayout((layout) => ({
      ...layout,
      treeCollapsed: !layout.treeCollapsed,
    }))
  }, [])
  const expandTree = useCallback(() => {
    setPaneLayout((layout) => ({ ...layout, treeCollapsed: false }))
  }, [])

  const draft =
    activeThreadId === null ? '' : (drafts[String(activeThreadId)] ?? '')
  // Snapshot the persisted draft that was present when a thread opened, so the
  // "Draft restored" note never appears for a draft the user just typed and
  // stays dismissed while they keep editing. The render guard keeps the
  // previous thread's snapshot from flashing on the new thread.
  useEffect(() => {
    if (activeThreadId === null) {
      setRestoredDraftSnapshot(null)
      return
    }
    const persisted = draftsRef.current[String(activeThreadId)]
    setRestoredDraftSnapshot(
      persisted ? { threadId: activeThreadId, text: persisted } : null,
    )
  }, [activeThreadId])
  const restoredDraft =
    restoredDraftSnapshot?.threadId === activeThreadId
      ? restoredDraftSnapshot.text
      : null
  // Drafts are persisted from the state React committed, never from inside an
  // updater: updaters must stay pure, and in development StrictMode calls them
  // twice. Writes are debounced, so flush when switching away from a thread.
  const flushDrafts = usePersistedDrafts(drafts)
  useEffect(() => {
    flushDrafts()
  }, [activeThreadId, flushDrafts])
  const handleDraftChange = useCallback(
    (text: string) => {
      if (activeThreadId === null) return
      setDrafts((prev) => setDraft(prev, activeThreadId, text))
      if (text.length === 0) {
        setRestoredDraftSnapshot((current) =>
          current?.threadId === activeThreadId ? null : current,
        )
      }
    },
    [activeThreadId],
  )
  const handleQuote = useCallback(
    (text: string) => {
      if (activeThreadId === null) return
      handleDraftChange(applyQuoteDraft(draft, text))
      setComposerFocusRequest((request) => request + 1)
    },
    [activeThreadId, draft, handleDraftChange],
  )
  const handleStarter = useCallback(
    (prompt: string) => {
      handleDraftChange(prompt)
      setComposerFocusRequest((request) => request + 1)
    },
    [handleDraftChange],
  )
  const handleUseSuggestion = useCallback(
    (text: string) => {
      handleDraftChange(text)
      setComposerFocusRequest((request) => request + 1)
    },
    [handleDraftChange],
  )
  const handleSidebarCollapse = useCallback((collapsed: boolean) => {
    setSidebarCollapsed(collapsed)
    writeSidebarCollapsed(collapsed)
  }, [])
  const activeThread = useMemo(
    () => threads.find((thread) => thread.id === activeThreadId) ?? null,
    [activeThreadId, threads],
  )
  const activeProjectId = activeThread?.project_id ?? null
  const engine = activeThread?.engine ?? 'openrouter'
  const codeSession = view.kind === 'session' && engine === 'opencode'
  // Name the tab after the open chat; Home and Help stay plain `Chat`.
  const activeThreadTitle = activeThread?.title ?? null
  useEffect(() => {
    document.title = documentTitle(activeThreadTitle)
  }, [activeThreadTitle])
  // Tool calls report absolute paths; the code pane wants them relative to
  // this thread's workspace, which only the OpenCode mapping knows.
  useEffect(() => {
    if (activeThreadId === null || engine !== 'opencode') {
      setCodeWorkspace(null)
      return
    }
    let cancelled = false
    void getOpenCodeSession(activeThreadId)
      .then((session) => {
        if (!cancelled) {
          setCodeWorkspace({ threadId: activeThreadId, path: session.workspace })
        }
      })
      .catch(() => {
        if (!cancelled) setCodeWorkspace(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeThreadId, engine])
  const chat = useChat(activeThreadId ?? 0, engine)
  const currentTurnKey = lastUserTurnKey(chat.messages)
  // Token updates rewrite the assistant row but keep the last user cutoff, so
  // the filtered calls stay referentially stable for memoized activity views.
  const runCalls = useMemo(
    () => currentRunCalls(chat.toolCalls, chat.messages),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chat.toolCalls, currentTurnKey],
  )
  const { suggestions: followUps, dismiss: dismissFollowUps } = useFollowUps(
    activeThreadId ?? 0,
    chat.messages,
    chat.isStreaming,
  )
  const { runs, connection, refresh: refreshRuns } = useActiveRuns()
  const refreshMemory = useCallback(async (threadId: number | null) => {
    const seq = ++memorySeqRef.current
    if (threadId === null) {
      setMemoryEntries([])
      return
    }
    try {
      const entries = await getThreadMemory(threadId)
      if (seq === memorySeqRef.current) setMemoryEntries(entries)
    } catch {
      if (seq === memorySeqRef.current) setMemoryEntries([])
    }
  }, [])
  // Load memory for the active thread; a stale response cannot overwrite a
  // newer thread's strip.
  useEffect(() => {
    setMemoryEntries([])
    void refreshMemory(activeThreadId)
  }, [activeThreadId, refreshMemory])
  const memoryStreamRef = useRef({ activeThreadId, isStreaming: chat.isStreaming })
  // The memory tool may edit files during a run; refetch once it settles.
  useEffect(() => {
    const seen = memoryStreamRef.current
    memoryStreamRef.current = { activeThreadId, isStreaming: chat.isStreaming }
    if (
      seen.activeThreadId === activeThreadId &&
      seen.isStreaming &&
      !chat.isStreaming
    ) {
      void refreshMemory(activeThreadId)
    }
  }, [activeThreadId, chat.isStreaming, refreshMemory])
  const handleRemoveMemory = useCallback(
    async (entry: MemoryEntry) => {
      const threadId = activeThreadIdRef.current
      if (threadId === null) return
      try {
        const entries = await deleteMemoryEntry(threadId, {
          scope: entry.scope,
          file: entry.file,
          index: entry.index,
          text: entry.text,
        })
        if (activeThreadIdRef.current === threadId) {
          memorySeqRef.current += 1
          setMemoryEntries(entries)
        }
      } catch {
        // A stale entry (409) or other failure: reload the current list.
        if (activeThreadIdRef.current === threadId) {
          await refreshMemory(threadId)
        }
      }
    },
    [refreshMemory],
  )
  // Switching threads or finishing a send changes what is running: refetch
  // then rather than waiting for the next poll.
  const runsSeenRef = useRef({ activeThreadId, isStreaming: chat.isStreaming })
  useEffect(() => {
    const seen = runsSeenRef.current
    runsSeenRef.current = { activeThreadId, isStreaming: chat.isStreaming }
    if (
      seen.activeThreadId !== activeThreadId ||
      (seen.isStreaming && !chat.isStreaming)
    ) {
      refreshRuns()
    }
  }, [activeThreadId, chat.isStreaming, refreshRuns])
  useEscapeStop(
    chat.isStreaming,
    chat.abort,
    modal !== null ||
      settingsOpen ||
      openCodeModal ||
      addProjectOpen ||
      shortcutsOpen ||
      paletteOpen,
  )
  const activeAgent = useMemo(
    () =>
      activeThread
        ? (agents.find((agent) => agent.id === activeThread.agent_id) ?? null)
        : null,
    [activeThread, agents],
  )
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null
  const selectedFolderId =
    typeof folderFilter === 'number' ? folderFilter : null
  const unfiledCounts = useMemo(() => {
    const counts: Record<number, number> = {}
    for (const item of threads) {
      if (item.project_id != null && item.folder_id == null) {
        counts[item.project_id] = (counts[item.project_id] ?? 0) + 1
      }
    }
    return counts
  }, [threads])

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

  const refreshProjects = useCallback(async () => {
    try {
      setProjects(await listProjects())
    } catch {
      // Kept empty on failure; the UI degrades gracefully.
    }
  }, [])

  const refreshFolders = useCallback(async (projectList: Project[]) => {
    const results = await Promise.all(
      projectList.map((project) =>
        listFolders(project.id).catch(() => [] as Folder[]),
      ),
    )
    setFolders(results.flat())
  }, [])

  // Only a complete snapshot can establish that Home is empty.
  useEffect(() => {
    let cancelled = false
    void Promise.all([listAgents(), listThreads(), listProjects()]).then(
      ([fetchedAgents, fetchedThreads, fetchedProjects]) => {
        if (cancelled) return
        setAgents(fetchedAgents)
        setThreads(fetchedThreads)
        setProjects(fetchedProjects)
        setHomeStatus('ready')
        void refreshFolders(fetchedProjects)
      },
      () => {
        if (!cancelled) setHomeStatus('error')
      },
    )
    return () => { cancelled = true }
  }, [loadAttempt, refreshFolders])

  useEffect(() => {
    void getOpenCodeConfig().then(setConfig).catch(() => setConfig(null))
  }, [])

  // Apply the cached theme immediately, then let the server value win. The
  // inline script in index.html normally did the first part before paint.
  useEffect(() => {
    applyTheme(theme)
    void (async () => {
      const stored = await getTheme().catch(() => null)
      // A pick the user made while this was in flight wins over the server.
      if (themeTouchedRef.current) return
      if (stored && isThemeId(stored.theme)) {
        themeRef.current = stored.theme
        applyTheme(stored.theme)
        setTheme(stored.theme)
      }
    })()
  }, [])

  useEffect(() => {
    applyFontSize(fontSize)
  }, [fontSize])

  // Record every opened session in one place, so the rail, new chats and
  // OpenCode creation all feed the Continue strip without each remembering to.
  // Each run either stops without touching the state or puts `view.threadId`
  // at the front of it, so the re-render it causes stops at the first check.
  useEffect(() => {
    if (view.kind !== 'session') return
    if (recentThreadIds[0] === view.threadId) return
    const next = pushRecent(recentThreadIds, view.threadId)
    // An id the history cannot hold is dropped by pushRecent. Recording it
    // would change nothing but the array's identity, and re-run this for ever.
    if (next[0] !== view.threadId) return
    writeRecent(next)
    setRecentThreadIds(next)
  }, [view, recentThreadIds])

  // Unsaved editor text lives only in memory, so leaving the page is the one
  // way it is truly lost. The buffer store is not reactive and a keystroke
  // re-renders the pane, not this shell, so the store is read when the event
  // fires: a listener armed from a render-time count would be stale. Every
  // thread counts, not just the one on screen, so the listener never changes.
  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (!hasDirtyBuffers()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const handleFontSizeChange = useCallback((next: FontSize) => {
    applyFontSize(next)
    setFontSize(next)
  }, [])

  const handleThemeChange = useCallback((next: ThemeId) => {
    themeTouchedRef.current = true
    const seq = ++themeSeqRef.current
    const previous = themeRef.current
    themeRef.current = next
    setThemeError(null)
    applyTheme(next)
    setTheme(next)
    void updateTheme(next).catch(() => {
      // Only the newest save may roll the UI back.
      if (seq !== themeSeqRef.current) return
      themeRef.current = previous
      applyTheme(previous)
      setTheme(previous)
      setThemeError('Could not save the theme.')
    })
  }, [])

  // Slash commands and skills are only meaningful for OpenCode sessions. Load
  // them when the active engine is OpenCode; other engines clear the lists.
  useEffect(() => {
    if (engine !== 'opencode') {
      setOpencodeCommands([])
      setOpencodeSkills([])
      return
    }
    let cancelled = false
    void getOpenCodeCommands()
      .then((result) => {
        if (!cancelled) setOpencodeCommands(result.commands)
      })
      .catch(() => {
        // Leave the list empty; unknown slash text is sent as a normal message.
      })
    void getOpenCodeSkills()
      .then((result) => {
        if (!cancelled) setOpencodeSkills(result.skills)
      })
      .catch(() => {
        // Leave the list empty; a missing skill endpoint just hides skills.
      })
    return () => {
      cancelled = true
    }
  }, [engine])

  const slashItems = useMemo<SlashItem[]>(
    () =>
      engine === 'opencode'
        ? [
            ...opencodeCommands.map((command) => ({
              kind: 'command' as const,
              name: command.name,
              description: command.description,
            })),
            ...opencodeSkills.map((skill) => ({
              kind: 'skill' as const,
              name: skill.id,
              description: skill.description ?? skill.name,
            })),
          ]
        : [],
    [engine, opencodeCommands, opencodeSkills],
  )

  // The agents a chat can be started with: never the internal OpenCode row,
  // which is created through its own dialog and keeps its own agent picker.
  const chatAgents = useMemo(() => agents.filter((item) => !item.system), [agents])

  // Starts a local chat, optionally with a starter prompt already in the
  // composer. `initialDraft` is only kept once the thread exists.
  const createChat = useCallback(
    async (agent?: Agent, initialDraft?: string) => {
      // A local chat is unfiled; leave any folder-scoped list behind so the
      // new thread is visible and selected.
      setSelectedProjectId(null)
      setFolderFilter(null)
      const chosen = agent ?? chatAgents[0]
      if (!chosen) {
        setModal({ agent: null }) // No agents yet — create one first.
        return
      }
      try {
        const thread = await createThread(chosen.id)
        await refreshThreads()
        if (initialDraft) {
          setDrafts((prev) => setDraft(prev, thread.id, initialDraft))
        }
        setView({ kind: 'session', threadId: thread.id })
        setSidebarOpen(false)
      } catch {
        // Thread creation failed; keep the current view.
      }
    },
    [chatAgents, refreshThreads],
  )

  const handleNewChat = useCallback(
    (agent?: Agent) => createChat(agent),
    [createChat],
  )

  const handleNewChatShortcut = useCallback(() => {
    void handleNewChat()
  }, [handleNewChat])
  useShortcuts(
    {
      onSearch: () => setPaletteOpen(true),
      onNewChat: handleNewChatShortcut,
      onHelp: () => setShortcutsOpen(true),
      onToggleEditor: codeSession ? toggleEditor : undefined,
    },
    !shortcutsOpen &&
      modal === null &&
      !settingsOpen &&
      !openCodeModal &&
      !addProjectOpen &&
      !paletteOpen,
  )

  const handleCreateOpenCodeThread = useCallback(
    async (input: OpenCodeThreadInput) => {
      const thread = await createOpenCodeThread(input)
      await Promise.all([refreshThreads(), refreshProjects()])
      setView({ kind: 'session', threadId: thread.id })
      setSidebarOpen(false)
    },
    [refreshProjects, refreshThreads],
  )

  const handleSelectThread = useCallback((threadId: number) => {
    setView({ kind: 'session', threadId })
    setSidebarOpen(false)
    // Opened from home: bump the thread's project to the front of the rail.
    const thread = threads.find((item) => item.id === threadId)
    if (thread?.project_id != null) void touchProject(thread.project_id)
  }, [threads])

  const handleSelectProject = useCallback((projectId: number | null) => {
    // Clicking any project — including the current one — shows all folders.
    setFolderFilter(null)
    setSelectedProjectId(projectId)
    setView({ kind: 'home' })
    setSidebarOpen(false)
    if (projectId !== null) void touchProject(projectId)
  }, [])

  const handleHome = useCallback(() => {
    setSelectedProjectId(null)
    setFolderFilter(null)
    setView({ kind: 'home' })
    setSidebarOpen(false)
  }, [])

  const handleSelectFolder = useCallback(
    (projectId: number, folderId: number) => {
      setSelectedProjectId(projectId)
      setFolderFilter(folderId)
      setView({ kind: 'home' })
      setSidebarOpen(false)
      void touchProject(projectId)
      // A folder holding exactly one session opens it straight away; anything
      // else stays on the filtered list.
      const inside = threads.filter(
        (item) => item.project_id === projectId && item.folder_id === folderId,
      )
      if (inside.length === 1) {
        setView({ kind: 'session', threadId: inside[0].id })
      }
    },
    [threads],
  )

  const handleSelectUnfiled = useCallback((projectId: number) => {
    setSelectedProjectId(projectId)
    setFolderFilter('unfiled')
    setView({ kind: 'home' })
    setSidebarOpen(false)
    void touchProject(projectId)
  }, [])

  const handleCreateFolder = useCallback(
    async (projectId: number, name: string) => {
      await createFolder(projectId, name)
      await refreshFolders(projects)
    },
    [projects, refreshFolders],
  )

  const handleRenameFolder = useCallback(
    async (folderId: number, name: string) => {
      await updateFolder(folderId, { name })
      await refreshFolders(projects)
    },
    [projects, refreshFolders],
  )

  const handleDeleteFolder = useCallback(
    async (folder: Folder) => {
      await deleteFolder(folder.id)
      if (folderFilter === folder.id) setFolderFilter(null)
      await Promise.all([refreshFolders(projects), refreshThreads()])
    },
    [folderFilter, projects, refreshFolders, refreshThreads],
  )

  const handleMoveThread = useCallback(
    async (threadId: number, folderId: number | null) => {
      try {
        await moveThread(threadId, folderId)
        await refreshThreads()
      } catch (error) {
        window.alert(
          error instanceof Error ? error.message : 'Could not move the session.',
        )
      }
    },
    [refreshThreads],
  )

  const handleAbort = useCallback(() => {
    chat.abort()
  }, [chat])

  const handleSend = useCallback(
    (text: string) => {
      if (activeThreadId === null) return
      setInputHistory(appendInputHistory(activeThreadId, text))
      if (engine === 'opencode') {
        if (text.trim().toLowerCase() === '/compact') {
          void chat.compact()
          return
        }
        const parsed = parseCommandDraft(text, opencodeCommands)
        if (parsed) {
          void chat.runCommand(parsed.name, parsed.args)
          return
        }
        const parsedSkill = parseSkillDraft(text, opencodeSkills)
        if (parsedSkill) {
          void chat.runSkill(parsedSkill.id, parsedSkill.args)
          return
        }
      }
      void chat.send(text)
    },
    [activeThreadId, chat, engine, opencodeCommands, opencodeSkills],
  )

  const handleCreateAgent = useCallback(
    async (input: AgentInput) => {
      await createAgent(input)
      await refreshAgents()
    },
    [refreshAgents],
  )

  const handleUpdateAgent = useCallback(
    async (agent: Agent, input: AgentInput) => {
      await updateAgent(agent.id, input)
      await refreshAgents()
    },
    [refreshAgents],
  )

  const handleDeleteAgent = useCallback(
    async (agent: Agent) => {
      await deleteAgent(agent.id) // 409 (in use) is surfaced to the caller
      await Promise.all([refreshAgents(), refreshThreads()])
    },
    [refreshAgents, refreshThreads],
  )

  const handleSaveAgent = useCallback(
    async (input: AgentInput) => {
      if (!modal) return
      if (modal.agent) await handleUpdateAgent(modal.agent, input)
      else await handleCreateAgent(input)
    },
    [handleCreateAgent, handleUpdateAgent, modal],
  )

  const handleDeleteModalAgent = useCallback(async () => {
    if (!modal?.agent) return
    await handleDeleteAgent(modal.agent)
  }, [handleDeleteAgent, modal])

  const handleRenameThread = useCallback(
    async (threadId: number, title: string) => {
      await renameThread(threadId, title)
      await refreshThreads()
    },
    [refreshThreads],
  )

  const handleRenameProject = useCallback(
    async (projectId: number, name: string) => {
      await renameProject(projectId, name)
      const nextProjects = await listProjects()
      setProjects(nextProjects)
      await refreshThreads()
    },
    [refreshThreads],
  )

  const handleDeleteThread = useCallback(
    async (threadId: number) => {
      await deleteThread(threadId)
      // The thread cannot be reopened, so its unsaved text would only keep
      // the reload prompt alive with no way to review or clear it.
      dropThreadBuffers(threadId)
      await refreshThreads()
      if (activeThreadId === threadId) {
        setView({ kind: 'home' })
      }
    },
    [activeThreadId, refreshThreads],
  )

  const handleForkThread = useCallback(
    async (messageId: number) => {
      if (activeThreadId === null) return
      const fork =
        engine === 'opencode'
          ? await forkOpenCode(activeThreadId, messageId)
          : await forkThread(activeThreadId, messageId)
      await chat.load()
      await refreshThreads()
      setView({ kind: 'session', threadId: fork.id })
    },
    [activeThreadId, chat, engine, refreshThreads],
  )

  const handleDeleteMessage = useCallback(
    async (messageId: number) => {
      if (activeThreadId === null) return
      await chat.deleteMessage(messageId)
    },
    [activeThreadId, chat],
  )

  const handleAddProject = useCallback(
    async (path: string) => {
      const project = await addProject(path)
      await refreshProjects()
      await refreshFolders([...projects, project])
      setSelectedProjectId(project.id)
      setFolderFilter(null)
      setView({ kind: 'home' })
      setAddProjectOpen(false)
    },
    [projects, refreshFolders, refreshProjects],
  )

  const handleDeleteProject = useCallback(
    async (project: Project) => {
      await deleteProject(project.id)
      await refreshProjects()
      await refreshFolders(projects.filter((item) => item.id !== project.id))
      if (selectedProjectId === project.id) {
        setSelectedProjectId(null)
        setFolderFilter(null)
      }
    },
    [projects, refreshFolders, refreshProjects, selectedProjectId],
  )

  // OpenCode threads are owned by a hidden system agent that is filtered from
  // the agent list, so they are ready without a visible agent.
  const chatReady =
    activeThreadId !== null && (engine === 'opencode' || activeAgent !== null)
  // A pending question pauses the run, so sending another turn would race it.
  const hasPendingQuestion = chat.forms.some((form) => form.status === 'pending')
  // The live OpenCode agent, keyed by thread so a session switch never shows
  // the previous session's agent before its state loads.
  const [openCodeAgent, setOpenCodeAgent] = useState<{
    threadId: number
    agent: string
  } | null>(null)
  const handleOpenCodeAgentChange = useCallback(
    (agent: string) => {
      setOpenCodeAgent({ threadId: activeThreadId ?? 0, agent })
    },
    [activeThreadId],
  )
  // Active model context window, reported by OpenCodeControls for the
  // composer's ContextRing. Clear it on thread switch so the previous
  // session's window never shows against the new thread's token count.
  const [openCodeContextWindow, setOpenCodeContextWindow] =
    useState<number | null>(null)
  useEffect(() => {
    setOpenCodeContextWindow(null)
  }, [activeThreadId])
  const agentName =
    engine === 'opencode'
      ? openCodeAgent?.threadId === activeThreadId
        ? openCodeAgent.agent
        : 'OpenCode'
      : activeAgent?.name
  const paletteActions: PaletteAction[] = [
    { id: 'new-chat', label: 'New chat' },
    { id: 'new-session', label: 'New session' },
    { id: 'add-project', label: 'Add project' },
    { id: 'settings', label: 'Settings' },
  ]

  const paneOrder = paneLayout.order
  const railIndex = paneOrder.indexOf('rail')
  const chatIndex = paneOrder.indexOf('chat')
  const codeIndex = paneOrder.indexOf('code')
  // A collapsed rail is not rendered on desktop, so its 240px belong to the
  // panes. Mirrors clampCodeWidth's bounds for the drag handle.
  const railWidth = !sidebarCollapsed || sidebarOpen ? RAIL_WIDTH : 0
  const minCodeWidth = 320
  const maxCodeWidth = maxCodeWidthFor(viewportWidth, railWidth)
  const renderedCodeWidth = clampCodeWidth(
    paneLayout.codeWidth,
    viewportWidth,
    railWidth,
  )
  const railMenu = (
    <PaneMenu
      label="Rail"
      canMoveLeft={railIndex > 0}
      canMoveRight={railIndex < paneOrder.length - 1}
      onMoveLeft={() => movePaneById('rail', -1)}
      onMoveRight={() => movePaneById('rail', 1)}
      placement="top"
    />
  )
  const chatMenu = (
    <PaneMenu
      label="Chat"
      canMoveLeft={chatIndex > 0}
      canMoveRight={chatIndex < paneOrder.length - 1}
      onMoveLeft={() => movePaneById('chat', -1)}
      onMoveRight={() => movePaneById('chat', 1)}
    />
  )
  const codeMenu = (
    <PaneMenu
      label="Code pane"
      canMoveLeft={codeIndex > 0}
      canMoveRight={codeIndex < paneOrder.length - 1}
      onMoveLeft={() => movePaneById('code', -1)}
      onMoveRight={() => movePaneById('code', 1)}
      treeCollapsed={paneLayout.treeCollapsed}
      onToggleTree={toggleTree}
      onClose={() =>
        setPaneLayout((layout) => ({ ...layout, codeOpen: false }))
      }
    />
  )
  // Overlay mode has no reorder menu; the close button replaces it. The tree
  // toggle stays on CodePane's own Files button.
  const overlayCloseButton = <OverlayCloseButton onClose={toggleEditor} />
  const codePaneElement = (
    <Suspense
      fallback={
        <CodePaneLoading isNarrow={isNarrow} onClose={toggleEditor} />
      }
    >
      <CodePane
        threadId={activeThreadId ?? 0}
        treeCollapsed={paneLayout.treeCollapsed}
        onToggleTree={toggleTree}
        onExpandTree={expandTree}
        paneMenu={isNarrow ? overlayCloseButton : codeMenu}
        openRequest={openRequest}
        onOpenRequestHandled={handleOpenRequestHandled}
        toolCalls={runCalls}
      />
    </Suspense>
  )
  const railWrapperClass =
    'h-full shrink-0 ' +
    (sidebarOpen
      ? 'fixed inset-y-0 left-0 z-40 shadow-lg md:static md:shadow-none'
      : 'hidden md:block')
  const runInbox = (
    <RunInbox
      runs={runs}
      connection={connection}
      activeThreadId={activeThreadId}
      onOpen={handleSelectThread}
      onStop={(runId) => {
        void abortRun(runId)
          .then(refreshRuns)
          .catch(() => {})
      }}
    />
  )
  const railElement = (
    <AppRail
      runInbox={runInbox}
      projects={projects}
      selectedProjectId={selectedProjectId}
      folders={folders}
      unfiledCounts={unfiledCounts}
      selectedFolderId={selectedFolderId}
      folderFilter={folderFilter}
      onSelectFolder={handleSelectFolder}
      onSelectUnfiled={handleSelectUnfiled}
      onCreateFolder={handleCreateFolder}
      onRenameFolder={handleRenameFolder}
      onDeleteFolder={handleDeleteFolder}
      section={
        settingsOpen ? 'settings' : view.kind === 'help' ? 'help' : 'home'
      }
      onHome={handleHome}
      onSelectProject={handleSelectProject}
      agents={chatAgents}
      onNewChat={(agent) => void handleNewChat(agent)}
      onNewSession={() => setOpenCodeModal(true)}
      onAddProject={() => {
        setAddProjectOpen(true)
        setSidebarOpen(false)
      }}
      onSettings={() => {
        setSettingsOpen(true)
        setSidebarOpen(false)
      }}
      onHelp={() => {
        setView({ kind: 'help' })
        setSidebarOpen(false)
      }}
      onDeleteProject={handleDeleteProject}
      onCollapse={() => handleSidebarCollapse(true)}
      paneMenu={codeSession ? railMenu : undefined}
    />
  )
  const showSidebarButton = sidebarCollapsed ? (
    <div className="hidden px-[var(--space-2)] pt-[var(--space-2)] md:flex">
      <button
        type="button"
        aria-label="Show sidebar"
        className="shell-button"
        onClick={() => handleSidebarCollapse(false)}
      >
        <PanelLeftIcon />
      </button>
    </div>
  ) : null
  const sessionContent =
    view.kind === 'session' && activeThreadId !== null ? (
      <>
        {USE_AUI_CHAT ? (
          <AuiChatView
            key={activeThreadId}
            threadId={activeThreadId}
            chat={chat}
            onForkThread={handleForkThread}
            onReply={handleDraftChange}
            onQuote={handleQuote}
            onStarter={handleStarter}
            onDeleteMessage={handleDeleteMessage}
            agentName={agentName}
            threadTitle={activeThread?.title}
            projectName={activeThread?.project_name ?? undefined}
            projectPath={
              projects.find((project) => project.id === activeThread?.project_id)
                ?.path
            }
            onHome={handleHome}
            onSelectProject={
              activeThread?.project_id != null
                ? () => handleSelectProject(activeThread.project_id ?? null)
                : undefined
            }
            onRenameTitle={
              activeThread
                ? (title) => handleRenameThread(activeThread.id, title)
                : undefined
            }
            onRenameProject={
              activeProjectId !== null
                ? (name) => handleRenameProject(activeProjectId, name)
                : undefined
            }
            engine={engine}
            editorOpen={paneLayout.codeOpen}
            onToggleEditor={engine === 'opencode' ? toggleEditor : undefined}
            paneMenu={codeSession ? chatMenu : undefined}
          />
        ) : (
          <ChatView
            threadId={activeThreadId}
            chat={chat}
            onForkThread={handleForkThread}
            onReply={handleDraftChange}
            onStarter={handleStarter}
            onDeleteMessage={handleDeleteMessage}
            agentName={agentName}
            threadTitle={activeThread?.title}
            projectName={activeThread?.project_name ?? undefined}
            projectPath={
              projects.find((project) => project.id === activeThread?.project_id)
                ?.path
            }
            onHome={handleHome}
            onSelectProject={
              activeThread?.project_id != null
                ? () => handleSelectProject(activeThread.project_id ?? null)
                : undefined
            }
            onRenameTitle={
              activeThread
                ? (title) => handleRenameThread(activeThread.id, title)
                : undefined
            }
            onRenameProject={
              activeProjectId !== null
                ? (name) => handleRenameProject(activeProjectId, name)
                : undefined
            }
            engine={engine}
            editorOpen={paneLayout.codeOpen}
            onToggleEditor={engine === 'opencode' ? toggleEditor : undefined}
            paneMenu={codeSession ? chatMenu : undefined}
          />
        )}
        {chat.isStreaming && !USE_AUI_CHAT && (
          <div className="mx-auto flex w-full max-w-[945px] shrink-0 justify-end px-[var(--space-3)] pt-[var(--space-2)]">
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
        {activeThreadId !== null && (
          <FollowUpSuggestions
            suggestions={followUps}
            onPick={handleUseSuggestion}
            onDismiss={dismissFollowUps}
          />
        )}
        <div className="mx-auto w-full min-w-0 max-w-[945px] shrink-0">
          <div
            data-testid="above-composer-cards"
            className="max-h-[min(45dvh,calc(100dvh-16rem))] overflow-y-auto"
          >
            <ActivityDrawer
              calls={runCalls}
              subagents={chat.subagents}
              threadId={activeThreadId ?? undefined}
              onOpenFile={engine === 'opencode' ? openFile : undefined}
              workspace={
                codeWorkspace?.threadId === activeThreadId
                  ? codeWorkspace.path
                  : undefined
              }
            />
            <MemoryChips entries={memoryEntries} onRemove={handleRemoveMemory} />
            {!USE_AUI_CHAT && (
              <>
                <FormBar
                  forms={chat.forms}
                  onSubmit={(id, answer) => void chat.replyForm(id, answer)}
                  onCancel={(id) => void chat.cancelForm(id)}
                />
                <PermissionBar
                  permissions={chat.permissions}
                  onReply={(id, decision) => void chat.replyPermission(id, decision)}
                />
              </>
            )}
          </div>
          <div className="px-[var(--space-6)] pb-[var(--space-6)] max-md:px-[var(--space-3)]">
            <Composer
              key={activeThreadId ?? 'new'}
              draft={draft}
              onDraftChange={handleDraftChange}
              onSend={handleSend}
              inputHistory={inputHistory}
              restoredDraft={restoredDraft}
              focusRequest={composerFocusRequest}
              agent={activeAgent}
              onAgentClick={(agent) => void handleNewChat(agent)}
              disabled={!chatReady || chat.isStreaming || hasPendingQuestion}
              onSearchFiles={
                engine === 'opencode' && activeThreadId !== null
                  ? (q) =>
                      searchWorkspaceFiles(activeThreadId, q).then(
                        (response) => response.files,
                      )
                  : undefined
              }
              slashItems={slashItems}
              onCompact={
                engine === 'opencode'
                  ? () => void chat.compact()
                  : undefined
              }
              compactDisabled={
                chat.isStreaming ||
                chat.messages.length === 0 ||
                chat.compactionDraft.running
              }
              compacting={chat.compactionDraft.running}
              contextUsage={
                engine === 'opencode'
                  ? {
                      used: chat.contextTokens ?? 0,
                      limit: openCodeContextWindow,
                      compacted: chat.contextCompacted,
                    }
                  : undefined
              }
              {...composerStopProps(USE_AUI_CHAT, chat.isStreaming, handleAbort)}
              toolbar={
                engine === 'opencode' ? (
                  <OpenCodeControls
                    threadId={activeThreadId}
                    disabled={chat.isStreaming}
                    onAgentChange={handleOpenCodeAgentChange}
                    onModelWindowChange={setOpenCodeContextWindow}
                  />
                ) : undefined
              }
            />
          </div>
        </div>
      </>
    ) : null

  return (
    <div className="flex h-dvh w-full overflow-hidden">
      {/* Mobile rail toggle — hidden from md up, and while the full-screen
          code overlay covers the app. */}
      {(!paneLayout.codeOpen || !isNarrow) && (
        <div className="fixed top-[var(--space-2)] left-[var(--space-2)] z-50 md:hidden">
          <button
            type="button"
            aria-label="Toggle sidebar"
            className="shell-button"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <PanelLeftIcon />
          </button>
        </div>
      )}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 md:hidden"
          style={{ backgroundColor: 'var(--overlay)' }}
          onClick={() => setSidebarOpen(false)}
          role="presentation"
        />
      )}
      {codeSession ? (
        <>
          {(!sidebarCollapsed || sidebarOpen) && (
            <div
              className={railWrapperClass}
              data-pane="rail"
              style={{ order: railIndex }}
            >
              {railElement}
            </div>
          )}
          <div
            data-pane="chat"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            style={{
              order: chatIndex,
              minWidth: paneLayout.codeOpen && !isNarrow
                ? MIN_CHAT_WIDTH
                : undefined,
            }}
          >
            {showSidebarButton}
            {sessionContent}
          </div>
          {paneLayout.codeOpen &&
            (isNarrow ? (
              <div
                data-pane="code"
                data-mode="overlay"
                className="fixed inset-0 z-40 flex min-h-0 min-w-0 flex-col overflow-hidden"
              >
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  {codePaneElement}
                </div>
              </div>
            ) : (
              <div
                data-pane="code"
                className="flex min-h-0 min-w-0 flex-none"
                style={{
                  order: codeIndex,
                  width: renderedCodeWidth,
                }}
              >
                {codeIndex !== 0 && (
                  <PaneResizer
                    width={renderedCodeWidth}
                    min={minCodeWidth}
                    max={maxCodeWidth}
                    side="right"
                    onChange={changeCodeWidth}
                    onReset={resetCodeWidth}
                  />
                )}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  {codePaneElement}
                </div>
                {codeIndex !== paneOrder.length - 1 && (
                  <PaneResizer
                    width={renderedCodeWidth}
                    min={minCodeWidth}
                    max={maxCodeWidth}
                    side="left"
                    onChange={changeCodeWidth}
                    onReset={resetCodeWidth}
                  />
                )}
              </div>
            ))}
        </>
      ) : (
        <>
          {(!sidebarCollapsed || sidebarOpen) && (
            <div className={railWrapperClass}>{railElement}</div>
          )}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {showSidebarButton}
            {view.kind === 'home' && (
              <HomeView
                status={homeStatus}
                onRetry={() => {
                  setHomeStatus('loading')
                  setLoadAttempt((attempt) => attempt + 1)
                }}
                threads={threads}
                projects={projects}
                selectedProjectId={selectedProjectId}
                activeThreadId={activeThreadId}
                folders={folders}
                folderFilter={folderFilter}
                onSelectFolder={(folderId) => setFolderFilter(folderId)}
                onSelectUnfiled={() => setFolderFilter('unfiled')}
                onCreateFolder={handleCreateFolder}
                onMoveThread={handleMoveThread}
                onClearProject={() => {
                  setSelectedProjectId(null)
                  setFolderFilter(null)
                }}
                onSelectThread={handleSelectThread}
                onNewSession={() => setOpenCodeModal(true)}
                agents={chatAgents}
                onNewChat={(agent) => void handleNewChat(agent)}
                onRenameThread={handleRenameThread}
                onDeleteThread={handleDeleteThread}
                recentThreadIds={recentThreadIds}
                onSelectProject={handleSelectProject}
                onAddProject={() => setAddProjectOpen(true)}
                onStartStarter={(prompt) => void createChat(undefined, prompt)}
              />
            )}

            {view.kind === 'help' && (
              <HelpView
                onHome={handleHome}
                onShortcuts={() => setShortcutsOpen(true)}
              />
            )}

            {sessionContent}
          </div>
        </>
      )}

      {settingsOpen && (
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          agents={agents}
          config={config}
          onCreateAgent={handleCreateAgent}
          onUpdateAgent={handleUpdateAgent}
          onDeleteAgent={handleDeleteAgent}
          theme={theme}
          onThemeChange={handleThemeChange}
          themeError={themeError}
          fontSize={fontSize}
          onFontSizeChange={handleFontSizeChange}
        />
      )}
      {modal && (
        <AgentModal
          agent={modal.agent}
          onSave={handleSaveAgent}
          onDelete={handleDeleteModalAgent}
          onClose={() => setModal(null)}
        />
      )}
      {openCodeModal && (
        <OpenCodeThreadModal
          initialWorkspace={selectedProject?.path}
          folderId={selectedFolderId}
          folderName={
            folders.find((folder) => folder.id === selectedFolderId)?.name
          }
          folderProjectPath={selectedProject?.path}
          onCreate={handleCreateOpenCodeThread}
          onClose={() => setOpenCodeModal(false)}
        />
      )}
      <Toaster />
      {paletteOpen && (
        <CommandPalette
          threads={threads}
          projects={projects}
          actions={paletteActions}
          onSelectThread={(threadId) => {
            setPaletteOpen(false)
            handleSelectThread(threadId)
          }}
          onSelectProject={(projectId) => {
            setPaletteOpen(false)
            handleSelectProject(projectId)
          }}
          onAction={(id: PaletteActionId) => {
            setPaletteOpen(false)
            if (id === 'new-chat') void handleNewChat()
            else if (id === 'new-session') setOpenCodeModal(true)
            else if (id === 'add-project') setAddProjectOpen(true)
            else setSettingsOpen(true)
          }}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {shortcutsOpen && (
        <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />
      )}
      {addProjectOpen && (
        <FolderPicker
          title="Add project"
          initialPath={selectedProject?.path}
          onSelect={(path) => void handleAddProject(path)}
          onClose={() => setAddProjectOpen(false)}
        />
      )}
    </div>
  )
}

/** Help: how projects, sessions, and settings fit together. */
function HelpView({
  onHome,
  onShortcuts,
}: {
  onHome?: () => void
  onShortcuts: () => void
}) {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto flex w-full max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-6)] max-md:px-[var(--space-3)]">
        <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
          <Breadcrumb
            items={[{ label: 'Home', onClick: onHome }, { label: 'Help' }]}
          />
          <button
            type="button"
            className="shell-button"
            onClick={onShortcuts}
          >
            Keyboard shortcuts
          </button>
        </div>
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          A project is a real folder on disk. Add one with{' '}
          <strong>Add project</strong>, then start a session to let the agent work
          inside that folder.
        </p>
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          The folder picker can browse any configured root and create new folders
          without leaving the app.
        </p>
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          Local chats and agents live in <strong>Settings</strong>. Switch an
          active session between <strong>plan</strong> and <strong>build</strong>{' '}
          from the session toolbar.
        </p>
      </div>
    </main>
  )
}
