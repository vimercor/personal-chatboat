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
export async function errorDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown }
    if (typeof body?.detail === 'string') return body.detail
    if (Array.isArray(body?.detail)) {
      // FastAPI 422 validation errors: [{loc, msg, ...}] — render one sentence.
      const parts = (body.detail as Array<{ msg?: string; loc?: unknown[] }>).map(
        (item) => {
          const field = Array.isArray(item.loc)
            ? String(item.loc[item.loc.length - 1])
            : 'input'
          const msg = (item.msg ?? 'invalid value').replace(/^value error,\s*/i, '')
          return `${field}: ${msg}`
        },
      )
      return parts.join('; ')
    }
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

/** POST that returns 204 No Content (no JSON body to parse). */
export async function postVoid(path: string, body: unknown): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    throw new ApiError(response.status, await errorDetail(response))
  }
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
