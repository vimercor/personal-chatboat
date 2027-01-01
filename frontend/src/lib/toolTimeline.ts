/** Files touched by the current run's editing tool calls, merged with git. */
import type { GitChangedFile, GitLetter } from '../api/opencode'
import type { ToolCall } from '../types'
import { filePathFromToolCall } from './toolCallFiles'

export type ToolTimelineLetter = 'M' | 'A'

export interface ToolFileChange {
  path: string
  status: ToolTimelineLetter
  tool: string
}

export interface MergedChange {
  path: string
  status: GitLetter
  origin: 'git' | 'tool' | 'both'
  tool?: string
  additions?: number
  deletions?: number
}

/** Only tools that mutate a file belong in the run's change timeline. */
const TIMELINE_TOOLS = new Set(['edit', 'patch', 'write'])

function toolStatus(tool: string): ToolTimelineLetter {
  return tool === 'write' ? 'A' : 'M'
}

/**
 * Files touched by this run's edit/patch/write calls, in first-seen order.
 * A repeated path keeps its first position but takes the latest status/tool.
 */
export function toolTimelineFiles(
  calls: ToolCall[],
  workspace?: string,
): ToolFileChange[] {
  const files = new Map<string, ToolFileChange>()
  for (const call of calls) {
    if (!TIMELINE_TOOLS.has(call.name)) continue
    const path = filePathFromToolCall(call, workspace)
    if (path === null) continue
    files.set(path, { path, status: toolStatus(call.name), tool: call.name })
  }
  return [...files.values()]
}

/**
 * Git files keep their order and status; paths also touched by a tool call in
 * this run are marked `both` with the tool name. Tool-only paths follow in
 * tool order.
 */
export function mergeChangeLists(
  gitFiles: GitChangedFile[],
  toolFiles: ToolFileChange[],
): MergedChange[] {
  const toolsByPath = new Map(toolFiles.map((file) => [file.path, file]))
  const gitPaths = new Set(gitFiles.map((file) => file.path))
  const merged: MergedChange[] = gitFiles.map((file) => {
    const tool = toolsByPath.get(file.path)
    const churn: Pick<MergedChange, 'additions' | 'deletions'> = {}
    if (file.additions !== undefined) churn.additions = file.additions
    if (file.deletions !== undefined) churn.deletions = file.deletions
    return tool === undefined
      ? { path: file.path, status: file.status, origin: 'git', ...churn }
      : {
          path: file.path,
          status: file.status,
          origin: 'both',
          tool: tool.tool,
          ...churn,
        }
  })
  for (const file of toolFiles) {
    if (gitPaths.has(file.path)) continue
    merged.push({
      path: file.path,
      status: file.status,
      origin: 'tool',
      tool: file.tool,
    })
  }
  return merged
}
