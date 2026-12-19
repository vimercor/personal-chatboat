export type PaneId = 'rail' | 'chat' | 'code'

export interface PaneLayout {
  order: PaneId[]
  codeOpen: boolean
  codeWidth: number
  treeCollapsed: boolean
}

export const PANE_LAYOUT_KEY = 'chatbot.paneLayout'
export const DEFAULT_PANE_LAYOUT: PaneLayout = {
  order: ['rail', 'chat', 'code'],
  codeOpen: false,
  codeWidth: 420,
  treeCollapsed: false,
}

const PANE_IDS: PaneId[] = ['rail', 'chat', 'code']
const MIN_CODE_WIDTH = 320
export const MIN_CHAT_WIDTH = 320
export const RAIL_WIDTH = 240

function isPaneId(value: unknown): value is PaneId {
  return typeof value === 'string' && PANE_IDS.includes(value as PaneId)
}

export function readPaneLayout(): PaneLayout {
  try {
    const raw = localStorage.getItem(PANE_LAYOUT_KEY)
    if (!raw) return { ...DEFAULT_PANE_LAYOUT }
    const parsed = JSON.parse(raw) as Partial<PaneLayout>
    const order =
      Array.isArray(parsed.order) &&
      parsed.order.length === 3 &&
      new Set(parsed.order).size === 3 &&
      parsed.order.every(isPaneId)
        ? parsed.order
        : [...DEFAULT_PANE_LAYOUT.order]
    const codeWidth =
      typeof parsed.codeWidth === 'number' &&
      Number.isFinite(parsed.codeWidth) &&
      parsed.codeWidth >= MIN_CODE_WIDTH
        ? parsed.codeWidth
        : DEFAULT_PANE_LAYOUT.codeWidth
    return {
      order,
      codeOpen:
        typeof parsed.codeOpen === 'boolean'
          ? parsed.codeOpen
          : DEFAULT_PANE_LAYOUT.codeOpen,
      codeWidth,
      treeCollapsed:
        typeof parsed.treeCollapsed === 'boolean'
          ? parsed.treeCollapsed
          : DEFAULT_PANE_LAYOUT.treeCollapsed,
    }
  } catch {
    return { ...DEFAULT_PANE_LAYOUT }
  }
}

export function writePaneLayout(layout: PaneLayout): void {
  try {
    localStorage.setItem(PANE_LAYOUT_KEY, JSON.stringify(layout))
  } catch {
    // Storage can be blocked; the in-memory choice still applies.
  }
}

export function movePane(
  order: PaneId[],
  id: PaneId,
  direction: -1 | 1,
): PaneId[] {
  const index = order.indexOf(id)
  const target = index + direction
  if (index < 0 || target < 0 || target >= order.length) return order
  const next = [...order]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

export function maxCodeWidthFor(
  viewport: number,
  railWidth = RAIL_WIDTH,
): number {
  // No absolute cap: the pane may take everything but the rail and the
  // chat's 320px floor, so the divider can cross the window's midpoint.
  return Math.max(MIN_CODE_WIDTH, viewport - railWidth - MIN_CHAT_WIDTH)
}

export function clampCodeWidth(
  width: number,
  viewport: number,
  railWidth = RAIL_WIDTH,
): number {
  return Math.max(
    MIN_CODE_WIDTH,
    Math.min(width, maxCodeWidthFor(viewport, railWidth)),
  )
}
