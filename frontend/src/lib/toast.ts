/** Tiny toast bus: any module can emit, the Toaster renders the latest. */

type Listener = (message: string) => void

const listeners = new Set<Listener>()

export function subscribeToast(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function toast(message: string): void {
  for (const listener of listeners) listener(message)
}
