import { describe, it, expect } from 'vitest'
import { createSSEParser } from './chat'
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

  it('ignores unknown event types and empty blocks', () => {
    const evs = events([
      'event: SOMETHING_ELSE\ndata: {"x":1}\n\n',
      '\n\n',
      'event: RUN_FINISHED\ndata: {"runId":"r"}\n\n',
    ])
    expect(evs).toEqual([{ type: 'RUN_FINISHED', runId: 'r' }])
  })
})
