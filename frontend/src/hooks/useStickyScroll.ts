/** Follows new content while the reader is at the bottom; otherwise holds their place. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { prefersReducedMotion } from '../lib/reducedMotion'
import {
  anchorTop,
  isNearBottom as nearBottom,
  pickAnchor,
  type AnchorRow,
  type ScrollAnchor,
} from '../lib/scrollAnchor'

function measureRows(el: HTMLElement): AnchorRow[] {
  const origin = el.getBoundingClientRect().top - el.scrollTop
  return Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'), (row) => ({
    id: Number(row.dataset.messageId),
    top: row.getBoundingClientRect().top - origin,
  }))
}

/**
 * `contentSignal` must change whenever the transcript grows, and start with
 * `0:` while there are no messages, so that the first load does not animate.
 */
export function useStickyScroll(
  scrollRef: RefObject<HTMLElement | null>,
  threadKey: number,
  contentSignal: string,
): { isNearBottom: boolean; scrollToBottom: () => void } {
  const [isNearBottom, setIsNearBottom] = useState(true)
  const pinned = useRef(true)
  const anchor = useRef<ScrollAnchor | null>(null)
  // A smooth scroll reports positions short of the bottom on its way there.
  const following = useRef(false)
  const lastTop = useRef(0)
  const previous = useRef<{ threadKey?: number; contentSignal: string }>({
    contentSignal,
  })

  const setPinned = useCallback((value: boolean) => {
    pinned.current = value
    setIsNearBottom(value)
  }, [])

  const toBottom = useCallback(
    (behavior: ScrollBehavior) => {
      const el = scrollRef.current
      if (!el) return
      following.current = behavior === 'smooth'
      lastTop.current = el.scrollTop
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ top: el.scrollHeight, behavior })
      } else {
        el.scrollTop = el.scrollHeight
      }
    },
    [scrollRef],
  )

  const scrollToBottom = useCallback(() => {
    setPinned(true)
    toBottom(prefersReducedMotion() ? 'auto' : 'smooth')
  }, [setPinned, toBottom])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => {
      const near = nearBottom(el.scrollHeight, el.scrollTop, el.clientHeight)
      const onTheWay = following.current && el.scrollTop > lastTop.current
      lastTop.current = el.scrollTop
      if (!near && onTheWay) return
      following.current = false
      anchor.current = near ? null : pickAnchor(measureRows(el), el.scrollTop)
      if (near !== pinned.current) setPinned(near)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [scrollRef, threadKey, setPinned])

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { threadKey, contentSignal }
    if (before.threadKey !== threadKey) {
      anchor.current = null
      setPinned(true)
      toBottom('auto')
      return
    }
    if (before.contentSignal === contentSignal) return
    if (pinned.current) {
      const instant = before.contentSignal.startsWith('0:') || prefersReducedMotion()
      toBottom(instant ? 'auto' : 'smooth')
      return
    }
    const el = scrollRef.current
    if (!el || !anchor.current) return
    const top = anchorTop(anchor.current, measureRows(el))
    if (top !== null && Math.abs(top - el.scrollTop) >= 1) el.scrollTop = top
  }, [scrollRef, threadKey, contentSignal, setPinned, toBottom])

  // A window resize changes how many lines fit; stay pinned to the latest
  // message only when the reader was already at the bottom.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (pinned.current) toBottom('auto')
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [scrollRef, threadKey, toBottom])

  return { isNearBottom, scrollToBottom }
}
