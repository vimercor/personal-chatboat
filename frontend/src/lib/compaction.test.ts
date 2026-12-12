import { describe, it, expect } from 'vitest'
import { mergeCompaction } from './compaction'
import type { Compaction } from '../types'

const c = (created_at: string, summary = 's'): Compaction => ({
  status: 'completed', summary, created_at,
})

describe('mergeCompaction', () => {
  it('adopts server data over a local provisional block', () => {
    const local = c('', 'streamed')
    const server = c('2026-12-09T10:00:00Z', 'full')
    expect(mergeCompaction(local, server)?.summary).toBe('full')
  })
  it('keeps the local block when the server has none', () => {
    expect(mergeCompaction(c('', 'streamed'), null)?.summary).toBe('streamed')
  })
  it('keeps the newer by created_at', () => {
    const older = c('2026-12-09T10:00:00Z')
    const newer = c('2026-12-09T11:00:00Z')
    expect(mergeCompaction(newer, older)?.created_at).toBe(newer.created_at)
    expect(mergeCompaction(older, newer)?.created_at).toBe(newer.created_at)
  })
  it('returns next when there is no previous', () => {
    expect(mergeCompaction(null, c('2026-12-09T10:00:00Z'))?.summary).toBe('s')
  })
  it('keeps the previous when the server returns a provisional', () => {
    const done = c('2026-12-09T10:00:00Z', 'done')
    expect(mergeCompaction(done, c('', 'x'))?.summary).toBe('done')
  })
  it('live summary survives a stale server refetch immediately after the stream ends', () => {
    const now = '2026-12-09T12:00:00.000Z'
    const live = c(now, 'streamed')
    const stale = c('2026-12-09T11:00:00Z', 'old from server')
    expect(mergeCompaction(live, stale)?.summary).toBe('streamed')
    expect(mergeCompaction(live, stale)?.created_at).toBe(now)
  })
})
