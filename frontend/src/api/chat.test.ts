import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSSEParser, parseSSEBlock, streamSSEGet } from './chat'
import type { ChatEvent } from '../types'

/** Feed chunks through ONE parser instance, as the real stream reader would. */
function events(chunks: string[]): ChatEvent[] {
  const parser = createSSEParser()
  const out: ChatEvent[] = []
  for (const chunk of chunks) out.push(...parser.push(chunk))
  out.push(...parser.flush())
  return out
}

describe('SSE chunk parser', () => {
  it('test_stream_parser_yields_typed_events_including_error', () => {
    const sse = [
      'event: RUN_STARTED\ndata: {"runId":"r1","threadId":"t1"}\n\n',
      'event: TEXT_MESSAGE_START\ndata: {"messageId":"m1"}\n\n',
      'event: TEXT_MESSAGE_CONTENT\ndata: {"delta":"Hello"}\n\n',
      'event: TEXT_MESSAGE_CONTENT\ndata: {"delta":" world"}\n\n',
      'event: TEXT_MESSAGE_END\ndata: {"messageId":"m1"}\n\n',
      'event: RUN_ERROR\ndata: {"message":"provider exploded"}\n\n',
      'event: RUN_FINISHED\ndata: {"runId":"r1"}\n\n',
    ]
    const evs = events(sse)

    expect(evs).toHaveLength(7)
    expect(evs[0]).toEqual({ type: 'RUN_STARTED', runId: 'r1', threadId: 't1' })
    expect(evs[1]).toEqual({ type: 'TEXT_MESSAGE_START', messageId: 'm1' })
    expect(evs[2]).toEqual({ type: 'TEXT_MESSAGE_CONTENT', delta: 'Hello' })
    expect(evs[3]).toEqual({ type: 'TEXT_MESSAGE_CONTENT', delta: ' world' })
    expect(evs[4]).toEqual({ type: 'TEXT_MESSAGE_END', messageId: 'm1' })
    expect(evs[5]).toEqual({
      type: 'RUN_ERROR',
      message: 'provider exploded',
    })
    expect(evs[5]).not.toHaveProperty('delta')
    expect(evs[6]).toEqual({ type: 'RUN_FINISHED', runId: 'r1' })
  })

  it('handles partial chunks split across reads', () => {
    const evs = events([
      'event: TEXT_MESSAGE_CONT',
      'ENT\ndata: {"del',
      'ta":"hi"}\n\nevent: RUN_FINISHED\ndata: {"runId":"r"}\n\n',
    ])
    expect(evs).toEqual([
      { type: 'TEXT_MESSAGE_CONTENT', delta: 'hi' },
      { type: 'RUN_FINISHED', runId: 'r' },
    ])
  })

  it('handles multi-line data fields', () => {
    const evs = events([
      'event: TEXT_MESSAGE_CONTENT\ndata: {"delta":"line1\\nline2"}\n\n',
    ])
    expect(evs).toEqual([{ type: 'TEXT_MESSAGE_CONTENT', delta: 'line1\nline2' }])
  })

  it('passes through OpenCode event types', () => {
    const evs = events([
      'event: PERMISSION_REQUEST\ndata: {"requestId":"per_1","action":"read","resources":["../.."],"message":null}\n\n',
      'event: FORM_REQUEST\ndata: {"formId":"frm_1","title":"Pick one","fields":[{"key":"choice","type":"string","options":[{"value":"a","label":"A"}]}]}\n\n',
      'event: FORM_RESOLVED\ndata: {"formId":"frm_1","answer":{"choice":"a"}}\n\n',
      'event: TOOL_CALL_START\ndata: {"toolCallId":"call_1","name":"read","input":{"path":"/tmp"}}\n\n',
      'event: TOOL_CALL_END\ndata: {"toolCallId":"call_1","status":"success","output":"ok"}\n\n',
      'event: USAGE_UPDATED\ndata: {"cost":0.5,"tokens":{"input":10}}\n\n',
      'event: TEXT_MESSAGE_REPLACE\ndata: {"messageId":4,"text":"fixed"}\n\n',
    ])

    expect(evs).toEqual([
      {
        type: 'PERMISSION_REQUEST',
        requestId: 'per_1',
        action: 'read',
        resources: ['../..'],
        message: null,
      },
      {
        type: 'FORM_REQUEST',
        formId: 'frm_1',
        title: 'Pick one',
        fields: [
          {
            key: 'choice',
            type: 'string',
            options: [{ value: 'a', label: 'A' }],
          },
        ],
      },
      { type: 'FORM_RESOLVED', formId: 'frm_1', answer: { choice: 'a' } },
      {
        type: 'TOOL_CALL_START',
        toolCallId: 'call_1',
        name: 'read',
        input: { path: '/tmp' },
      },
      {
        type: 'TOOL_CALL_END',
        toolCallId: 'call_1',
        status: 'success',
        output: 'ok',
      },
      { type: 'USAGE_UPDATED', cost: 0.5, tokens: { input: 10 } },
      { type: 'TEXT_MESSAGE_REPLACE', messageId: 4, text: 'fixed' },
    ])
  })

  it('passes through reasoning events', () => {
    const evs = events([
      'event: REASONING_START\ndata: {}\n\n',
      'event: REASONING_CONTENT\ndata: {"delta":"thinking"}\n\n',
      'event: REASONING_CONTENT\ndata: {"delta":" harder"}\n\n',
      'event: REASONING_END\ndata: {}\n\n',
    ])

    expect(evs).toEqual([
      { type: 'REASONING_START' },
      { type: 'REASONING_CONTENT', delta: 'thinking' },
      { type: 'REASONING_CONTENT', delta: ' harder' },
      { type: 'REASONING_END' },
    ])
  })

  it('ignores unknown event types and empty blocks', () => {
    const evs = events([
      'event: SOMETHING_ELSE\ndata: {"x":1}\n\n',
      '\n\n',
      'event: RUN_FINISHED\ndata: {"runId":"r"}\n\n',
    ])
    expect(evs).toEqual([{ type: 'RUN_FINISHED', runId: 'r' }])
  })

  it('test_passes_through_compaction_events', () => {
    const evs = events([
      'event: COMPACTION_STARTED\ndata: {"reason":"manual"}\n\n',
      'event: COMPACTION_CONTENT\ndata: {"delta":"Sum"}\n\n',
      'event: COMPACTION_ENDED\ndata: {"text":"Summary","reason":"manual","cost":0.2,"tokens":{"input":10}}\n\n',
      'event: COMPACTION_FAILED\ndata: {"message":"boom"}\n\n',
    ])
    expect(evs).toEqual([
      { type: 'COMPACTION_STARTED', reason: 'manual' },
      { type: 'COMPACTION_CONTENT', delta: 'Sum' },
      { type: 'COMPACTION_ENDED', text: 'Summary', reason: 'manual', cost: 0.2, tokens: { input: 10 } },
      { type: 'COMPACTION_FAILED', message: 'boom' },
    ])
  })

  it('test_parses_subagent_events', () => {
    const evs = events([
      'event: SUBAGENT_START\ndata: {"subagentId":"ses_c","agent":"librarian","title":"Research"}\n\n',
      'event: SUBAGENT_TOOL\ndata: {"subagentId":"ses_c","toolCallId":"c1","name":"read","status":"running","input":{"path":"a.ts"}}\n\n',
      'event: SUBAGENT_END\ndata: {"subagentId":"ses_c","status":"success"}\n\n',
    ])

    expect(evs).toEqual([
      { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
      {
        type: 'SUBAGENT_TOOL',
        subagentId: 'ses_c',
        toolCallId: 'c1',
        name: 'read',
        status: 'running',
        input: { path: 'a.ts' },
      },
      { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' },
    ])
  })
})

describe('SSE ids', () => {
  it('adds seq from an id line without an id key', () => {
    const ev = parseSSEBlock('id: 7\nevent: RUN_STARTED\ndata: {"runId":"r1","threadId":1}')
    expect(ev).toEqual({ type: 'RUN_STARTED', runId: 'r1', threadId: 1, seq: 7 })
    expect(ev).not.toHaveProperty('id')
  })

  it('parses RUN_TRUNCATED with its seq', () => {
    expect(parseSSEBlock('id: 4\nevent: RUN_TRUNCATED\ndata: {}')).toStrictEqual({
      type: 'RUN_TRUNCATED',
      seq: 4,
    })
  })

  it('adds seq to RUN_ERROR events', () => {
    expect(parseSSEBlock('id: 3\nevent: RUN_ERROR\ndata: {"message":"boom"}')).toStrictEqual({
      type: 'RUN_ERROR',
      message: 'boom',
      seq: 3,
    })
  })

  it('omits seq without a positive integer id', () => {
    for (const idLine of ['', 'id: 0\n', 'id: -1\n', 'id: 1.5\n', 'id: abc\n', 'id:\n']) {
      const ev = parseSSEBlock(`${idLine}event: REASONING_START\ndata: {}`)
      expect(ev).toStrictEqual({ type: 'REASONING_START' })
    }
  })

  it('gives each event in a multi-event chunk its own seq', () => {
    const evs = events([
      'id: 1\nevent: REASONING_START\ndata: {}\n\nid: 2\nevent: REASONING_END\ndata: {}\n\n' +
        'event: RUN_FINISHED\ndata: {}\n\nid: 4\nevent: RUN_FINISHED\ndata: {}',
    ])
    expect(evs.map((ev) => ev.seq)).toEqual([1, 2, undefined, 4])
  })
})

describe('streamSSEGet', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('GETs an event stream and yields parsed events', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('id: 1\nevent: RUN_FINISHED\ndata: {"runId":"r"}\n\n'))
    vi.stubGlobal('fetch', fetchMock)
    const signal = new AbortController().signal

    const out: ChatEvent[] = []
    for await (const ev of streamSSEGet('/api/x', signal)) out.push(ev)

    expect(out).toEqual([{ type: 'RUN_FINISHED', runId: 'r', seq: 1 }])
    expect(fetchMock).toHaveBeenCalledWith('/api/x', {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal,
    })
  })

  it('throws the server detail on an error response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('{"detail":"Run not found."}', { status: 404 }),
      ),
    )
    await expect(streamSSEGet('/api/x').next()).rejects.toMatchObject({
      message: 'chat stream failed: Run not found.',
      status: 404,
    })
  })
})
