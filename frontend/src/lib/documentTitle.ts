/**
 * The browser tab title.
 *
 * A session tab reads `Chat - <thread title>` so several open tabs stay
 * distinguishable; Home, Help and the first paint before the bundle runs read
 * the plain product name. The title is trimmed, never truncated: the thread's
 * own name is the thing that identifies the tab.
 */
export function documentTitle(threadTitle: string | null | undefined): string {
  const name = threadTitle?.trim()
  return name ? `Chat - ${name}` : 'Chat'
}