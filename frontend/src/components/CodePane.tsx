/** Read-only code pane: workspace tree, quick-open, tabs, and file viewer. */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ApiError } from '../api/client'
import {
  gitDiff,
  gitStatus,
  listWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
  WorkspaceConflictError,
  type ConflictState,
  type GitDiff,
  type GitStatus,
  type WorkspaceFile,
  type WorkspaceListing,
} from '../api/opencode'
import {
  bufferFromServer,
  bufferKey,
  dirtyPaths,
  dropBuffer,
  isDirty,
  readBuffer,
  savePayload,
  writeBuffer,
} from '../lib/editBuffers'
import {
  readCodeTabs,
  writeCodeTabs,
  type CodeTabsState,
} from '../lib/codeTabs'
import { filterFiles } from '../lib/codeTree'
import { toolTimelineFiles } from '../lib/toolTimeline'
import type { ToolCall } from '../types'
import { ChangesList } from './ChangesList'
import { CodeTabs } from './CodeTabs'
import { ConflictBanner } from './ConflictBanner'
import { DiffView } from './DiffView'
import { FileTree } from './FileTree'
import { FileViewer } from './FileViewer'

export interface OpenFileRequest {
  /** Thread that asked for the file; a remount must not replay another thread's request. */
  threadId: number
  path: string
  line?: number
  seq: number
}

interface CodePaneProps {
  threadId: number
  treeCollapsed: boolean
  onToggleTree: () => void
  onExpandTree: () => void
  paneMenu: ReactNode
  openRequest: OpenFileRequest | null
  onOpenRequestHandled: (seq: number) => void
  toolCalls?: ToolCall[]
}

interface ThreadTabs extends CodeTabsState {
  threadId: number
}

interface LoadedListing {
  threadId: number
  listing: WorkspaceListing
}

interface LoadedFile {
  threadId: number
  path: string
  file: WorkspaceFile
}

/** A save failure that belongs to one file of one thread; Task 8 renders it
 * beside it, and must match on both fields. */
interface SaveError {
  threadId: number
  path: string
  message: string
}

/** A save conflict, pinned to the thread whose file it belongs to. */
type HeldConflict = ConflictState & { threadId: number }

function readThreadTabs(threadId: number): ThreadTabs {
  return { threadId, ...readCodeTabs(threadId) }
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

/** Held save state is scoped to its file: only an event about that same thread
 * and path may settle it, never a tab switch or another file's save. */
function clearHeld<T extends { threadId: number; path: string }>(
  held: T | null,
  threadId: number,
  path: string,
): T | null {
  return held !== null && held.threadId === threadId && held.path === path
    ? null
    : held
}

/** Why the live file cannot take the typed text, or null when it can. */
function keepMineBlocked(
  conflict: ConflictState,
  file: WorkspaceFile | null,
): string | null {
  // The backend's PUT does not refuse binary content, so an enabled Keep mine
  // would silently overwrite a file the user never saw. Refusing is the safe
  // choice, and the banner states the reason so it is not a dead end.
  if (conflict.binary) return 'binary'
  if (conflict.too_large) return 'too_large'
  if (!conflict.deleted && file !== null && !file.writable) {
    return file.read_only_reason ?? 'read_only'
  }
  return null
}

/** Last path segment of the workspace, shown beside the title. */
function workspaceName(workspace: string): string {
  const trimmed = workspace.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || workspace
}

/** Keep persisted tabs that still exist; fall back to the first open tab. */
function reconcileTabs(
  tabs: CodeTabsState,
  files: string[],
  keep: ReadonlySet<string>,
): CodeTabsState {
  const available = new Set(files)
  const open = tabs.open.filter(
    (path) => available.has(path) || keep.has(path),
  )
  const active =
    tabs.active !== null && open.includes(tabs.active)
      ? tabs.active
      : (open[0] ?? null)
  return { open, active }
}

export function CodePane({
  threadId,
  treeCollapsed,
  onToggleTree,
  onExpandTree,
  paneMenu,
  openRequest,
  onOpenRequestHandled,
  toolCalls,
}: CodePaneProps) {
  const [loadedListing, setLoadedListing] = useState<LoadedListing | null>(null)
  const [listingStatus, setListingStatus] = useState<
    'loading' | 'ready' | 'error'
  >('loading')
  const [listingError, setListingError] = useState<string | null>(null)
  const [tabs, setTabs] = useState<ThreadTabs>(() => readThreadTabs(threadId))
  const [loadedFile, setLoadedFile] = useState<LoadedFile | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<{ path: string; line: number } | null>(
    null,
  )
  const [filter, setFilter] = useState('')
  const [resultIndex, setResultIndex] = useState(0)
  const [focusFilter, setFocusFilter] = useState(0)
  const [listingKey, setListingKey] = useState(0)
  const [fileKey, setFileKey] = useState(0)
  const [sidebar, setSidebar] = useState<'files' | 'changes'>('files')
  const [modes, setModes] = useState<Record<string, 'file' | 'diff'>>({})
  const [git, setGit] = useState<GitStatus | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [gitKey, setGitKey] = useState(0)
  // Manual refreshes bypass the server's short git-status cache; automatic
  // loads keep using it.
  const gitRefresh = useRef(false)
  const [diff, setDiff] = useState<{ path: string; value: GitDiff } | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)
  const [diffKey, setDiffKey] = useState(0)
  const [bufferTick, setBufferTick] = useState(0)
  const [reloadToken, setReloadToken] = useState(0)
  const [conflict, setConflict] = useState<HeldConflict | null>(null)
  const [saveError, setSaveError] = useState<SaveError | null>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const lastOpenSeq = useRef<number | null>(null)
  const requestedPaths = useRef<Set<string>>(new Set())
  const diffPaths = useRef<Set<string>>(new Set())
  const previousThread = useRef(threadId)
  const saving = useRef(false)
  // Buffer mutations this pane performed, per thread+path. A fetch records the
  // count it started under and drops its result if a save for that same file
  // landed meanwhile: the fetched revision is older than the saved text.
  const mutated = useRef(new Map<string, number>())

  const listing =
    loadedListing !== null && loadedListing.threadId === threadId
      ? loadedListing.listing
      : null
  const tabsCurrent = tabs.threadId === threadId
  const active = tabsCurrent ? tabs.active : null
  const file =
    loadedFile !== null &&
    loadedFile.threadId === threadId &&
    loadedFile.path === active
      ? loadedFile.file
      : null
  // The buffer store is not reactive: `bufferTick` re-derives these after the
  // pane writes a buffer, adopts server text or finishes a save.
  const buffer = useMemo(
    () => (active === null ? undefined : readBuffer(threadId, active)),
    [threadId, active, bufferTick],
  )
  const dirty = useMemo(
    () => new Set(dirtyPaths(threadId)),
    [threadId, bufferTick],
  )
  // Unsaved text wins over the last fetched content; the header keeps the
  // server's size and flags.
  const viewerFile =
    file === null ? null : { ...file, content: buffer?.text ?? file.content }
  const line =
    anchor !== null && anchor.path === active ? anchor.line : undefined
  const mode = active !== null ? (modes[active] ?? 'file') : 'file'
  const activeDiff =
    diff !== null && diff.path === active ? diff.value : null
  const filterActive = filter.trim() !== ''
  const results = useMemo(
    () =>
      listing !== null && filterActive
        ? filterFiles(listing.files, filter)
        : [],
    [listing, filter, filterActive],
  )
  const selectedIndex =
    results.length === 0 ? -1 : Math.min(resultIndex, results.length - 1)
  const selectedResult = selectedIndex >= 0 ? results[selectedIndex] : null

  // A new thread starts from its own stored tabs and an empty viewer.
  useEffect(() => {
    if (previousThread.current === threadId) return
    previousThread.current = threadId
    setTabs(readThreadTabs(threadId))
    setLoadedListing(null)
    setListingStatus('loading')
    setListingError(null)
    setLoadedFile(null)
    setFileLoading(false)
    setFileError(null)
    setAnchor(null)
    setFilter('')
    setModes({})
    diffPaths.current = new Set()
    gitRefresh.current = false
    setGit(null)
    setGitError(null)
    setDiff(null)
    setDiffLoading(false)
    setDiffError(null)
  }, [threadId])

  // Load the flat listing; refresh re-runs this and reconciles the tabs.
  useEffect(() => {
    let cancelled = false
    setListingStatus('loading')
    setListingError(null)
    listWorkspaceFiles(threadId)
      .then((result) => {
        if (cancelled) return
        setLoadedListing({ threadId, listing: result })
        setListingStatus('ready')
        // A truncated listing cannot prove an open tab is gone, and a file
        // just delivered by an open request may predate the cached listing.
        if (result.truncated) return
        // Unsaved text keeps its tab alive even when the listing stops
        // naming the file: only the tab can still show that text.
        const keep = new Set([
          ...requestedPaths.current,
          ...diffPaths.current,
          ...dirtyPaths(threadId),
        ])
        setTabs((current) =>
          current.threadId === threadId
            ? {
                threadId,
                ...reconcileTabs(current, result.files, keep),
              }
            : current,
        )
      })
      .catch((error) => {
        if (cancelled) return
        setListingStatus('error')
        setListingError(errorText(error, 'Could not load files'))
      })
    return () => {
      cancelled = true
    }
  }, [threadId, listingKey])

  // Refresh the working-tree status; selecting Changes and ↻ re-run this.
  useEffect(() => {
    let cancelled = false
    const forceRefresh = gitRefresh.current
    gitRefresh.current = false
    setGitError(null)
    const request = forceRefresh
      ? gitStatus(threadId, { refresh: true })
      : gitStatus(threadId)
    request
      .then((result) => {
        if (cancelled) return
        setGit(result)
      })
      .catch((error) => {
        if (cancelled) return
        setGit(null)
        setGitError(errorText(error, 'Could not load changes'))
      })
    return () => {
      cancelled = true
    }
  }, [threadId, gitKey])

  // Record that this pane wrote a buffer for one file, so an older fetch of it
  // is ignored. Keyed like the buffer store: thread id and path, never across
  // threads or paths.
  function noteMutation(path: string) {
    const key = bufferKey(threadId, path)
    mutated.current.set(key, (mutated.current.get(key) ?? 0) + 1)
  }

  // Read the active tab; a cancelled read never overwrites a newer one.
  useEffect(() => {
    if (active === null) {
      setLoadedFile(null)
      setFileLoading(false)
      setFileError(null)
      return
    }
    const key = bufferKey(threadId, active)
    const mutations = mutated.current.get(key) ?? 0
    let cancelled = false
    setFileLoading(true)
    setFileError(null)
    readWorkspaceFile(threadId, active)
      .then((result) => {
        if (cancelled) return
        setLoadedFile({ threadId, path: active, file: result })
        setFileLoading(false)
        // A save of this same file landed while the read was in flight, so the
        // result predates the text the user just saved: never adopt it back.
        if ((mutated.current.get(key) ?? 0) !== mutations) return
        const current = readBuffer(threadId, active)
        // Adopt the server text, unless the user has unsaved edits: those are
        // never replaced. A clean buffer follows the disk only when its
        // revision moved, and a reseed keeps the editor on the adopted text.
        const contested =
          current !== undefined &&
          isDirty(current) &&
          current.revision !== result.revision
        // A conflict held for this path is moot once the disk agrees with the
        // text's base again — a fetch settles its own path, not the tab that
        // happens to be on screen.
        if (!contested) {
          setConflict((held) => clearHeld(held, threadId, active))
        }
        if (current === undefined) {
          writeBuffer(
            threadId,
            active,
            bufferFromServer(result.content, result.revision),
          )
          setBufferTick((tick) => tick + 1)
          setReloadToken((token) => token + 1)
          return
        }
        if (isDirty(current)) {
          if (current.revision !== result.revision) {
            // Task 8 renders the conflict banner; until then it is held only.
            setConflict({
              threadId,
              path: active,
              revision: result.revision,
              content: result.content,
              size: result.size,
              binary: result.binary,
              too_large: result.too_large,
              deleted: false,
            })
          }
          return
        }
        if (current.revision !== result.revision) {
          writeBuffer(
            threadId,
            active,
            bufferFromServer(result.content, result.revision),
          )
          setBufferTick((tick) => tick + 1)
          setReloadToken((token) => token + 1)
        }
      })
      .catch((error) => {
        if (cancelled) return
        const current = readBuffer(threadId, active)
        if (
          error instanceof ApiError &&
          error.status === 404 &&
          current !== undefined &&
          isDirty(current)
        ) {
          // The file vanished on disk while the text is unsaved: keep the
          // editor on the typed text. Its base becomes "absent", so a save
          // sends `revision: null` and the server recreates it only while it
          // is still gone.
          writeBuffer(threadId, active, { ...current, revision: null })
          noteMutation(active)
          setBufferTick((tick) => tick + 1)
          setLoadedFile({
            threadId,
            path: active,
            file: {
              path: active,
              content: current.text,
              size: 0,
              binary: false,
              too_large: false,
              revision: null,
              writable: true,
              read_only_reason: null,
            },
          })
          setFileLoading(false)
          setConflict({
            threadId,
            path: active,
            revision: null,
            content: null,
            size: 0,
            binary: false,
            too_large: false,
            deleted: true,
          })
          return
        }
        setLoadedFile(null)
        setFileError(errorText(error, 'Could not open file'))
        setFileLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [threadId, active, fileKey])

  // Read the active diff; only a diff-mode tab fetches a patch.
  useEffect(() => {
    if (active === null || mode !== 'diff') {
      setDiff(null)
      setDiffLoading(false)
      setDiffError(null)
      return
    }
    let cancelled = false
    setDiffLoading(true)
    setDiffError(null)
    gitDiff(threadId, active)
      .then((value) => {
        if (cancelled) return
        setDiff({ path: active, value })
        setDiffLoading(false)
      })
      .catch((error) => {
        if (cancelled) return
        setDiff(null)
        setDiffError(errorText(error, 'Could not load diff'))
        setDiffLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [threadId, active, mode, diffKey])

  // Persist tabs per thread; never write the previous thread's state.
  useEffect(() => {
    if (tabs.threadId !== threadId) return
    writeCodeTabs(tabs.threadId, { open: tabs.open, active: tabs.active })
  }, [tabs, threadId])

  // A new open request (from a tool call) adds and activates the tab. Requests
  // are scoped to the thread that made them: remounting the pane must not
  // replay an old thread's file in the current workspace.
  useEffect(() => {
    if (openRequest === null) return
    if (openRequest.threadId !== threadId) return
    if (lastOpenSeq.current === openRequest.seq) return
    lastOpenSeq.current = openRequest.seq
    requestedPaths.current.add(openRequest.path)
    diffPaths.current.delete(openRequest.path)
    setModes((current) => ({ ...current, [openRequest.path]: 'file' }))
    setTabs((current) => {
      const base =
        current.threadId === threadId ? current : readThreadTabs(threadId)
      const open = base.open.includes(openRequest.path)
        ? base.open
        : [...base.open, openRequest.path]
      return { threadId, open, active: openRequest.path }
    })
    setAnchor(
      openRequest.line !== undefined
        ? { path: openRequest.path, line: openRequest.line }
        : null,
    )
    // Let the parent clear the delivered request so a remount cannot replay it.
    onOpenRequestHandled(openRequest.seq)
  }, [openRequest, threadId, onOpenRequestHandled])

  // Mod+P reveals the tree (the parent owns that) and focuses the filter.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = event.metaKey || event.ctrlKey
      if (!mod || event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() !== 'p') return
      event.preventDefault()
      onExpandTree()
      setSidebar('files')
      setFocusFilter((count) => count + 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onExpandTree])

  useEffect(() => {
    if (focusFilter === 0 || treeCollapsed) return
    filterRef.current?.focus()
  }, [focusFilter, treeCollapsed])

  const openPath = useCallback((path: string) => {
    diffPaths.current.delete(path)
    setModes((current) => ({ ...current, [path]: 'file' }))
    setTabs((current) => {
      const open = current.open.includes(path)
        ? current.open
        : [...current.open, path]
      return { ...current, open, active: path }
    })
    setAnchor(null)
  }, [])

  const openDiff = useCallback((path: string) => {
    diffPaths.current.add(path)
    setModes((current) => ({ ...current, [path]: 'diff' }))
    setTabs((current) => {
      const open = current.open.includes(path)
        ? current.open
        : [...current.open, path]
      return { ...current, open, active: path }
    })
    setAnchor(null)
  }, [])

  const showFile = useCallback((path: string) => {
    diffPaths.current.delete(path)
    setModes((current) => ({ ...current, [path]: 'file' }))
  }, [])

  const toolFiles = useMemo(
    () => toolTimelineFiles(toolCalls ?? [], git?.workspace),
    [toolCalls, git?.workspace],
  )

  // Git files open their diff; tool-only files open in the viewer so the
  // click always has a visible result.
  const openChange = useCallback(
    (path: string) => {
      if (git?.files.some((file) => file.path === path)) openDiff(path)
      else openPath(path)
    },
    [git?.files, openDiff, openPath],
  )

  function selectTab(path: string) {
    setTabs((current) => ({ ...current, active: path }))
    setAnchor(null)
  }

  function closeTab(path: string) {
    // Unsaved text dies with its tab: only a dirty close asks first, and a
    // declined close changes nothing at all.
    if (
      isDirty(readBuffer(threadId, path)) &&
      !window.confirm(`Discard unsaved changes to ${path}?`)
    ) {
      return
    }
    diffPaths.current.delete(path)
    setModes((current) => {
      if (!(path in current)) return current
      const next = { ...current }
      delete next[path]
      return next
    })
    setTabs((current) => {
      const index = current.open.indexOf(path)
      if (index === -1) return current
      const open = current.open.filter((item) => item !== path)
      const nextActive =
        current.active === path
          ? (open[Math.min(index, open.length - 1)] ?? null)
          : current.active
      return { ...current, open, active: nextActive }
    })
    dropBuffer(threadId, path)
    // A conflict or save failure belongs to a tab that no longer exists, and
    // would otherwise wait for a fetch or save of this path to clear it.
    setConflict((held) => clearHeld(held, threadId, path))
    setSaveError((held) => clearHeld(held, threadId, path))
    setBufferTick((tick) => tick + 1)
    if (path === active) setAnchor(null)
  }

  function refresh() {
    setListingKey((key) => key + 1)
    setFileKey((key) => key + 1)
    gitRefresh.current = true
    setGitKey((key) => key + 1)
    setDiffKey((key) => key + 1)
  }

  function selectChanges() {
    setSidebar('changes')
    gitRefresh.current = true
    setGitKey((key) => key + 1)
  }

  function showChanges() {
    onExpandTree()
    selectChanges()
  }

  function retryDiff() {
    setDiffKey((key) => key + 1)
  }

  function retryFile() {
    setFileKey((key) => key + 1)
  }

  // The banner and the save error belong to one file of one thread, and are
  // shown only while that file is the one on screen: another tab, another
  // thread's pane, or the diff view never carries them. A conflict is not
  // actionable before its file is loaded either, so a tab-return refetch never
  // flashes a button that could do nothing.
  const shownConflict =
    conflict !== null &&
    conflict.threadId === threadId &&
    conflict.path === active &&
    mode === 'file' &&
    file !== null
      ? conflict
      : null
  const keepMineBlock =
    shownConflict === null ? null : keepMineBlocked(shownConflict, file)
  const shownSaveError =
    saveError !== null &&
    saveError.threadId === threadId &&
    saveError.path === active
      ? saveError
      : null

  function handleChange(text: string) {
    if (active === null) return
    if (file === null) return
    // The first keystroke creates the buffer, carrying the revision the text
    // was built on so a save can prove the disk has not moved since.
    const current =
      readBuffer(threadId, active) ??
      bufferFromServer(file.content, file.revision)
    writeBuffer(threadId, active, { ...current, text })
    setBufferTick((tick) => tick + 1)
  }

  function save(revisionOverride?: string | null) {
    // Read the buffer at call time: a keystroke and Mod-s may share a tick.
    if (active === null) return
    if (file === null || !file.writable) return
    if (saving.current) return
    const current = readBuffer(threadId, active)
    if (current === undefined) return
    const path = active
    // "Keep mine" re-sends this same text against the revision the disk had at
    // the conflict; an ordinary save proves the revision it was built on. Only
    // an explicit override replaces it — the text itself is always the buffer's.
    const revision =
      revisionOverride === undefined ? current.revision : revisionOverride
    // A retry supersedes the last failure of the same file; another file's
    // failure is not this attempt's to clear.
    setSaveError((held) => clearHeld(held, threadId, path))
    saving.current = true
    writeWorkspaceFile(threadId, path, savePayload(current), revision)
      .then((result) => {
        // The typed text is already the buffer; only the revision moves. One
        // attempt, one write: this never re-sends the text, even when the
        // response says the file is not writable — it is adopted and that's it.
        writeBuffer(
          threadId,
          path,
          bufferFromServer(result.content, result.revision),
        )
        // Any read of this file still on the wire predates this save.
        noteMutation(path)
        setBufferTick((tick) => tick + 1)
        gitRefresh.current = true
        setGitKey((key) => key + 1)
        setDiffKey((key) => key + 1)
        // This save is the event that settles its own path, and only it.
        setConflict((held) => clearHeld(held, threadId, path))
        setSaveError((held) => clearHeld(held, threadId, path))
      })
      .catch((error: unknown) => {
        if (error instanceof WorkspaceConflictError) {
          // A save can outlive the text it was sent for: if the user reloaded
          // the disk's version meanwhile, the buffer is clean and there is
          // nothing left to choose, so a late 409 is dropped rather than
          // raising a conflict for text that no longer exists.
          if (!isDirty(readBuffer(threadId, path))) return
          // Held for its own file even when another tab is on screen: Task 8
          // shows it when that file is active again, matching thread and path.
          setConflict({
            threadId,
            path,
            revision: error.revision,
            content: error.content,
            size: error.size,
            binary: error.binary,
            too_large: error.too_large,
            deleted: error.deleted,
          })
        } else {
          setSaveError({
            threadId,
            path,
            message: errorText(error, 'Could not save file'),
          })
        }
      })
      .finally(() => {
        saving.current = false
      })
  }

  // "Reload their version" replaces the typed text with the disk's, at the
  // revision it had when the conflict was raised. Only on a confirmed discard.
  function reloadTheirVersion() {
    const held = shownConflict
    if (held === null || active === null) return
    if (held.deleted || held.content === null) return
    // Not offered for these, and never adopt an empty body if it were: a
    // binary or oversized conflict carries no text to reload.
    if (held.binary || held.too_large) return
    if (!window.confirm('Discard your unsaved changes?')) return
    const path = active
    writeBuffer(threadId, path, bufferFromServer(held.content, held.revision))
    // Any read still on the wire predates this adoption.
    noteMutation(path)
    setBufferTick((tick) => tick + 1)
    // Reseed the editable document, which drops its undo history.
    setReloadToken((token) => token + 1)
    setConflict((current) => clearHeld(current, threadId, path))
    // Freshly reloaded text is not the failure of an earlier save attempt.
    setSaveError((held) => clearHeld(held, threadId, path))
  }

  return (
    <section
      data-testid="code-pane"
      aria-label="Code pane"
      className="flex h-full min-h-0 min-w-0 flex-col"
      style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}
    >
      <header
        className="flex min-h-14 flex-none items-center gap-[var(--space-2)] border-b px-[var(--space-3)] py-[var(--space-2)]"
        style={{ borderColor: 'var(--edge)' }}
      >
        <span className="flex-none text-sm font-medium">Editor</span>
        {listing !== null && (
          <span
            className="min-w-0 truncate text-xs"
            title={listing.workspace}
            style={{ color: 'var(--ink-faint)' }}
          >
            {workspaceName(listing.workspace)}
          </span>
        )}
        <div className="ml-auto flex flex-none items-center gap-[var(--space-1)]">
          {git?.is_repo !== false && (
            <button
              type="button"
              aria-label="Git changes"
              title="Git changes"
              className="flex items-center gap-[var(--space-1)] rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-xs"
              style={{ color: 'var(--ink-muted)' }}
              onClick={showChanges}
            >
              <span aria-hidden="true">⎇</span>
              {git !== null && git.files.length > 0 && (
                <span>{git.files.length}</span>
              )}
            </button>
          )}
          <button
            type="button"
            aria-label="Files"
            aria-expanded={!treeCollapsed}
            title={treeCollapsed ? 'Show file tree' : 'Hide file tree'}
            className="flex items-center gap-[var(--space-1)] rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-xs"
            style={{ color: 'var(--ink-muted)' }}
            onClick={onToggleTree}
          >
            <span aria-hidden="true">{treeCollapsed ? '▸' : '▾'}</span>
            <span>Files</span>
          </button>
          <button
            type="button"
            aria-label="Refresh files"
            title="Refresh files"
            className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-sm leading-none"
            style={{ color: 'var(--ink-muted)' }}
            onClick={refresh}
          >
            <span aria-hidden="true">↻</span>
          </button>
          {paneMenu}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside
          hidden={treeCollapsed}
          className="flex w-[200px] flex-none flex-col border-r"
          style={{ borderColor: 'var(--edge)' }}
        >
          <div className="flex flex-none items-center gap-[var(--space-1)] p-[var(--space-1)]">
            <button
              type="button"
              aria-pressed={sidebar === 'changes'}
              className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[1px] text-xs"
              style={{
                backgroundColor:
                  sidebar === 'changes' ? 'var(--accent-soft)' : 'transparent',
                color:
                  sidebar === 'changes' ? 'var(--ink)' : 'var(--ink-faint)',
              }}
              onClick={selectChanges}
            >
              Changes
            </button>
            <button
              type="button"
              aria-pressed={sidebar === 'files'}
              className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[1px] text-xs"
              style={{
                backgroundColor:
                  sidebar === 'files' ? 'var(--accent-soft)' : 'transparent',
                color: sidebar === 'files' ? 'var(--ink)' : 'var(--ink-faint)',
              }}
              onClick={() => setSidebar('files')}
            >
              Files
            </button>
          </div>
          {sidebar === 'changes' ? (
            <div className="min-h-0 flex-1 overflow-auto">
              <ChangesList
                files={git?.files ?? []}
                toolFiles={toolFiles}
                repo={git?.repo ?? null}
                branch={git?.branch ?? null}
                activePath={active !== null && mode === 'diff' ? active : null}
                error={gitError}
                loading={git === null && gitError === null}
                onOpen={openChange}
              />
            </div>
          ) : (
            <>
              <div className="flex flex-none flex-col gap-[var(--space-1)] p-[var(--space-1)]">
                <input
                  ref={filterRef}
                  aria-label="Filter files"
                  placeholder="Filter files…"
                  value={filter}
                  aria-activedescendant={
                    selectedResult !== null
                      ? `code-pane-result-${selectedIndex}`
                      : undefined
                  }
                  onChange={(event) => {
                    setFilter(event.target.value)
                    setResultIndex(0)
                  }}
                  onKeyDown={(event) => {
                    if (results.length === 0) return
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      setResultIndex((index) =>
                        Math.min(index + 1, results.length - 1),
                      )
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      setResultIndex((index) => Math.max(index - 1, 0))
                    } else if (event.key === 'Enter' && selectedResult !== null) {
                      event.preventDefault()
                      openPath(selectedResult)
                    }
                  }}
                  className="w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[1px] text-xs"
                  style={{
                    borderColor: 'var(--edge)',
                    backgroundColor: 'var(--surface)',
                    color: 'var(--ink)',
                  }}
                />
                {listing?.truncated === true && (
                  <p
                    className="px-[var(--space-1)] text-[0.7rem]"
                    style={{ color: 'var(--ink-faint)' }}
                  >
                    File list truncated at 5,000 files; quick-open may miss some.
                  </p>
                )}
                {listingError !== null && (
                  <p
                    role="alert"
                    className="px-[var(--space-1)] text-[0.7rem]"
                    style={{ color: 'var(--accent)' }}
                  >
                    Could not load files: {listingError}
                  </p>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                {listing === null ? (
                  listingStatus === 'loading' ? (
                    <p
                      className="px-[var(--space-2)] py-[var(--space-1)] text-xs"
                      style={{ color: 'var(--ink-faint)' }}
                    >
                      Loading files…
                    </p>
                  ) : null
                ) : filterActive ? (
                  results.length === 0 ? (
                    <p
                      className="px-[var(--space-2)] py-[var(--space-1)] text-xs"
                      style={{ color: 'var(--ink-faint)' }}
                    >
                      No files match
                    </p>
                  ) : (
                    <ul className="flex flex-col p-[var(--space-1)] text-sm">
                      {results.map((path, index) => {
                        const isActive = path === active
                        const isSelected = index === selectedIndex
                        return (
                          <li key={path}>
                            <button
                              type="button"
                              id={`code-pane-result-${index}`}
                              aria-current={isActive ? 'true' : undefined}
                              data-selected={isSelected ? 'true' : undefined}
                              title={path}
                              className="flex w-full min-w-0 items-center rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-left"
                              style={{
                                backgroundColor: isSelected
                                  ? 'var(--accent-soft)'
                                  : isActive
                                    ? 'var(--surface)'
                                    : 'transparent',
                                color:
                                  isSelected || isActive
                                    ? 'var(--ink)'
                                    : 'var(--ink-muted)',
                              }}
                              onClick={() => openPath(path)}
                            >
                              <span className="truncate">{path}</span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )
                ) : (
                  <FileTree
                    files={listing.files}
                    activePath={active}
                    onOpenFile={openPath}
                  />
                )}
              </div>
            </>
          )}
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <CodeTabs
            open={tabsCurrent ? tabs.open : []}
            active={active}
            onSelect={selectTab}
            onClose={closeTab}
            dirty={dirty}
          />
          {shownConflict !== null && (
            <ConflictBanner
              conflict={shownConflict}
              canKeepMine={keepMineBlock === null}
              keepMineReason={keepMineBlock}
              onKeepMine={() => save(shownConflict.revision)}
              onReloadTheir={reloadTheirVersion}
            />
          )}
          {shownSaveError !== null && (
            <p
              role="alert"
              className="flex-none truncate border-b px-[var(--space-3)] py-[var(--space-1)] text-xs"
              style={{
                backgroundColor: 'var(--danger-soft)',
                color: 'var(--danger)',
                borderColor: 'var(--danger)',
              }}
            >
              Could not save {shownSaveError.path}: {shownSaveError.message}
            </p>
          )}
          {active !== null && mode === 'diff' ? (
            <DiffView
              path={active}
              patch={activeDiff?.patch ?? null}
              loading={
                diffLoading || (activeDiff === null && diffError === null)
              }
              error={diffError}
              truncated={activeDiff?.truncated ?? false}
              deleted={activeDiff?.deleted ?? false}
              head={activeDiff?.head ?? null}
              worktree={activeDiff?.worktree ?? null}
              binary={activeDiff?.binary ?? false}
              sidesTruncated={activeDiff?.sides_truncated ?? false}
              canShowFile={!(activeDiff?.deleted ?? false)}
              onShowFile={() => showFile(active)}
              onRetry={retryDiff}
            />
          ) : (
            <FileViewer
              file={viewerFile}
              loading={
                fileLoading ||
                (active !== null && file === null && fileError === null)
              }
              error={fileError}
              line={line}
              canShowDiff={
                git?.is_repo === true &&
                (git.files.find((f) => f.path === active)?.status ?? 'D') !== 'D'
              }
              onShowDiff={() => {
                if (active !== null) openDiff(active)
              }}
              editable={file !== null && file.writable}
              reloadToken={reloadToken}
              eol={buffer?.eol}
              dominantEol={buffer?.dominantEol}
              onChange={handleChange}
              onSave={save}
              onRetry={retryFile}
            />
          )}
        </div>
      </div>
    </section>
  )
}
