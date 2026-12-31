/** Pure math for keeping a transcript pinned, or anchored where it is being read. */
export const NEAR_BOTTOM_PX = 80

export interface AnchorRow {
  id: number
  /** Distance from the top of the scrollable content. */
  top: number
}

export interface ScrollAnchor {
  id: number
  /** How far the viewport top sits below the row top. */
  offset: number
}

export function isNearBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  threshold = NEAR_BOTTOM_PX,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= threshold
}

export function pickAnchor(rows: AnchorRow[], viewportTop: number): ScrollAnchor | null {
  let picked = rows[0]
  for (const row of rows) {
    if (row.top <= viewportTop) picked = row
  }
  return picked ? { id: picked.id, offset: viewportTop - picked.top } : null
}

/** The scrollTop that puts the anchor back where it was, or null if its row is gone. */
export function anchorTop(anchor: ScrollAnchor, rows: AnchorRow[]): number | null {
  const row = rows.find((r) => r.id === anchor.id)
  return row ? row.top + anchor.offset : null
}
