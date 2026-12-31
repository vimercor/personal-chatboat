/** Follow-up prompt suggestions for the latest completed assistant turn. */
import { ApiError, errorDetail } from './client'

export async function fetchFollowUps(
  threadId: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const response = await fetch(`/api/threads/${threadId}/suggestions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
  })
  if (!response.ok) {
    throw new ApiError(response.status, await errorDetail(response))
  }
  const body = (await response.json()) as { suggestions?: unknown }
  if (!Array.isArray(body?.suggestions)) return []
  return body.suggestions.filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0,
  )
}
