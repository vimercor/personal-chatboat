/** Shared fetch helpers: typed JSON requests and typed HTTP errors. */

export class ApiError extends Error {
  readonly status: number
  readonly detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

/**
 * Extracts a human-readable detail from an error response body.
 * The backend returns FastAPI-style `{"detail": "..."}` envelopes
 * (e.g. status 409 when an agent is in use).
 */
async function errorDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown }
    if (typeof body?.detail === 'string') return body.detail
    if (body?.detail != null) return JSON.stringify(body.detail)
  } catch {
    // non-JSON body; fall through to generic message
  }
  return `HTTP ${response.status}`
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  if (!response.ok) {
    throw new ApiError(response.status, await errorDetail(response))
  }
  return (await response.json()) as T
}

export async function getJSON<T>(path: string): Promise<T> {
  return request<T>(path)
}

export async function postJSON<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function putJSON<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function del(path: string): Promise<void> {
  const response = await fetch(path, { method: 'DELETE' })
  if (!response.ok) {
    throw new ApiError(response.status, await errorDetail(response))
  }
}
