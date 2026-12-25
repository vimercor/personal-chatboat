import { describe, it, expect } from 'vitest'
import {
  startRun,
  upsertTool,
  endRun,
  closeRunning,
  matchedCallIds,
  subagentLabel,
  formatElapsed,
} from './subagentView'
import type { SubagentRun, ToolCall } from '../types'

const start = {
  type: 'SUBAGENT_START' as const,
  subagentId: 'ses_c',
  agent: 'librarian',
  title: 'Research',
}

function run(partial: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: 'ses_c',
    agent: 'librarian',
    title: 'Research',
    status: 'running',
    startedAt: 1_000,
    calls: [],
    ...partial,
  }
}

describe('subagentView', () => {
  it('test_start_is_idempotent_and_falls_back_to_a_placeholder_agent', () => {
    const once = startRun([], start, 5_000)
    expect(once).toEqual([run({ startedAt: 5_000 })])

    // A repeated start never resets the elapsed clock.
    expect(startRun(once, start, 9_000)).toEqual(once)

    const bare = startRun([], { ...start, agent: '', title: '' }, 5_000)
    expect(bare[0].agent).toBe('subagent')
    expect(bare[0].title).toBe('')
  })

  it('test_parallel_subagents_keep_their_own_tools', () => {
    const runs = [run(), run({ id: 'ses_d', agent: 'oracle', title: 'Review' })]
    const withTool = upsertTool(runs, {
      type: 'SUBAGENT_TOOL',
      subagentId: 'ses_d',
      toolCallId: 'c1',
      name: 'read',
      status: 'running',
    })
    expect(withTool[0].calls).toEqual([])
    expect(withTool[1].calls).toEqual([
      {
        id: 'c1',
        name: 'read',
        input: undefined,
        status: 'running',
        output: undefined,
        error: undefined,
      },
    ])

    // A second event for the same tool updates in place, never duplicates.
    const done = upsertTool(withTool, {
      type: 'SUBAGENT_TOOL',
      subagentId: 'ses_d',
      toolCallId: 'c1',
      name: 'read',
      status: 'success',
      output: 'ok',
    })
    expect(done[1].calls).toHaveLength(1)
    expect(done[1].calls[0].status).toBe('success')
    expect(done[1].calls[0].output).toBe('ok')
  })

  it('test_tool_event_for_an_unknown_run_is_ignored', () => {
    const runs = [run()]
    expect(
      upsertTool(runs, {
        type: 'SUBAGENT_TOOL',
        subagentId: 'ses_nope',
        toolCallId: 'c1',
        name: 'read',
        status: 'running',
      }),
    ).toEqual(runs)
  })

  it('test_end_is_idempotent', () => {
    const ended = endRun(
      [run()],
      { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' },
      7_000,
    )
    expect(ended[0].status).toBe('success')
    expect(ended[0].endedAt).toBe(7_000)

    const again = endRun(
      ended,
      { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'failed' },
      8_000,
    )
    expect(again[0].status).toBe('success')
    expect(again[0].endedAt).toBe(7_000)
  })

  it('test_close_running_marks_only_running_runs_interrupted', () => {
    const runs = [run(), run({ id: 'ses_d', status: 'success', endedAt: 2_000 })]
    const closed = closeRunning(runs, 9_000)
    expect(closed[0].status).toBe('interrupted')
    expect(closed[0].endedAt).toBe(9_000)
    expect(closed[1].status).toBe('success')
    expect(closed[1].endedAt).toBe(2_000)
  })

  it('test_matched_call_ids_joins_by_session_id_then_description', () => {
    const calls: ToolCall[] = [
      // Rule 1: a continuation call names the child outright.
      {
        id: 't1',
        name: 'subagent',
        status: 'running',
        input: { agent: 'oracle', sessionID: 'ses_d' },
      },
      // Rule 2: the child's title begins with the call's description.
      {
        id: 't2',
        name: 'task',
        status: 'running',
        input: { subagent_type: 'librarian', description: 'Research' },
      },
      // Rule 3: no confident match — keep both.
      {
        id: 't3',
        name: 'subagent',
        status: 'running',
        input: { agent: 'librarian', description: 'Something else entirely' },
      },
      // Not a subagent call at all.
      { id: 't4', name: 'read', status: 'running', input: { path: 'a.ts' } },
    ]
    const runs = [
      run({ id: 'ses_c', agent: 'librarian', title: 'Research' }),
      run({ id: 'ses_d', agent: 'oracle', title: 'Review' }),
    ]
    expect(matchedCallIds(calls, runs)).toEqual(new Set(['t1', 't2']))
  })

  it('test_matched_call_ids_is_one_to_one_on_prefix_descriptions', () => {
    // Both descriptions prefix the same title. Only the longer one may claim
    // the card; hiding the other would make that delegation disappear.
    const calls: ToolCall[] = [
      { id: 't1', name: 'subagent', status: 'running', input: { description: 'Research' } },
      { id: 't2', name: 'subagent', status: 'running', input: { description: 'Research more' } },
    ]
    const runs = [run({ id: 'ses_a', title: 'Research more deeply' })]
    expect(matchedCallIds(calls, runs)).toEqual(new Set(['t2']))
  })

  it('test_subagent_label_reads_either_agent_key', () => {
    expect(
      subagentLabel({
        id: 't1',
        name: 'subagent',
        status: 'running',
        input: { agent: 'oracle', description: 'Review' },
      }),
    ).toEqual({ agent: 'oracle', description: 'Review' })
    expect(
      subagentLabel({
        id: 't2',
        name: 'task',
        status: 'running',
        input: { subagent_type: 'librarian', description: 'Research' },
      }),
    ).toEqual({ agent: 'librarian', description: 'Research' })
    expect(subagentLabel({ id: 't3', name: 'read', status: 'running', input: {} })).toBeNull()
    expect(subagentLabel({ id: 't4', name: 'subagent', status: 'running' })).toBeNull()
  })

  it('test_format_elapsed_pads_seconds_and_clamps_negatives', () => {
    expect(formatElapsed(0, 0)).toBe('0:00')
    expect(formatElapsed(0, 42_000)).toBe('0:42')
    expect(formatElapsed(0, 61_000)).toBe('1:01')
    expect(formatElapsed(5_000, 1_000)).toBe('0:00')
  })
})
