// Where each person's tile goes on the call screen. Pure geometry, no imports:
// the same file is used by the web app (client/src/call/callLayout.ts) and the
// mobile app (mobile/src/call/callLayout.ts). Keep both byte-identical:
// `node scripts/check-shared.mjs` checks it.
//
//   1 person   your own preview fills the screen (plus the invite prompt)
//   2 people   the other person fills the screen; you are a draggable corner box
//   3–6        everyone, you included once, in a grid that fits the usable area
//   pinned     one person on the main stage, everyone else in a thumbnail strip
//
// Tiles never reorder: the caller passes people in join order. Only rectangles
// change between layouts, so video elements are moved, never recreated.

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type LayoutMode = 'solo' | 'pair' | 'grid' | 'pinned'

export interface CallLayout {
  mode: LayoutMode
  /** Tile rectangle per person. In `pair` mode yourself is absent: you are the corner box. */
  tiles: Record<string, Rect>
  /** Which tiles are thumbnails (pinned mode): smaller labels, no badges that cover faces. */
  thumbnails: string[]
}

export interface LayoutInput {
  /** Everyone with a tile, in join order, yourself included. */
  ids: string[]
  selfId: string
  /** Locally pinned person, if any (only used with 3 or more people). */
  pinnedId: string | null
  /** The whole screen: 1–2 person layouts use it edge to edge. */
  screen: Rect
  /** The space left for tiles after safe areas, the header and the control bar. */
  area: Rect
  /** Space between tiles. */
  gap: number
}

/** Tiles wider than 16:9 or narrower than 9:16 crop faces badly: shrink them instead. */
const MAX_ASPECT = 16 / 9
const MIN_ASPECT = 9 / 16

export function layoutCall({ ids, selfId, pinnedId, screen, area, gap }: LayoutInput): CallLayout {
  const tiles: Record<string, Rect> = {}
  if (ids.length <= 1) {
    for (const id of ids) tiles[id] = screen
    return { mode: 'solo', tiles, thumbnails: [] }
  }
  if (ids.length === 2) {
    for (const id of ids) if (id !== selfId) tiles[id] = screen
    return { mode: 'pair', tiles, thumbnails: [] }
  }

  if (pinnedId && ids.includes(pinnedId)) {
    const others = ids.filter((id) => id !== pinnedId)
    const { stage, thumbs } = pinnedRects(others.length, area, gap)
    tiles[pinnedId] = stage
    others.forEach((id, i) => (tiles[id] = thumbs[i]))
    return { mode: 'pinned', tiles, thumbnails: others }
  }

  gridRects(ids.length, area, gap).forEach((rect, i) => (tiles[ids[i]] = rect))
  return { mode: 'grid', tiles, thumbnails: [] }
}

interface Arrangement {
  /** Tiles per row (per column when transposed). */
  rows: number[]
  /** Every tile as wide as those in the fullest row; shorter rows are centered. */
  uniform: boolean
  /** Lay the rows out as columns instead. */
  transpose?: boolean
}

/** Narrow portrait vs wide/landscape arrangements for 3–6 people. */
function candidates(count: number, narrow: boolean): Arrangement[] {
  switch (count) {
    case 3:
      return narrow
        ? [{ rows: [1, 2], uniform: false }]
        : [
            { rows: [3], uniform: false },
            { rows: [1, 2], uniform: false, transpose: true },
          ]
    case 4:
      return [{ rows: [2, 2], uniform: true }]
    case 5:
      return [{ rows: narrow ? [2, 2, 1] : [3, 2], uniform: true }]
    case 6:
      return [{ rows: narrow ? [2, 2, 2] : [3, 3], uniform: true }]
    default: {
      // Not used by the app (it stops at 6), but stays sensible for any count.
      const columns = Math.ceil(Math.sqrt(count * (narrow ? 0.6 : 1.5)))
      const rows: number[] = []
      for (let left = count; left > 0; left -= columns) rows.push(Math.min(columns, left))
      return [{ rows, uniform: true }]
    }
  }
}

export function gridRects(count: number, area: Rect, gap: number): Rect[] {
  const narrow = area.width < area.height
  let best: Rect[] = []
  let bestScore = -1
  for (const arrangement of candidates(count, narrow)) {
    const rects = arrange(arrangement, area, gap)
    // The smallest tile's largest square: how big the smallest face can be.
    const score = Math.min(...rects.map((r) => Math.min(r.width, r.height)))
    if (score > bestScore + 0.5) {
      best = rects
      bestScore = score
    }
  }
  return best
}

function arrange({ rows, uniform, transpose }: Arrangement, area: Rect, gap: number): Rect[] {
  // Transposed: lay out in a swapped space, then swap back.
  const space = transpose ? { ...area, width: area.height, height: area.width } : area
  const rowCount = rows.length
  const maxColumns = Math.max(...rows)
  const rowHeight = (space.height - gap * (rowCount - 1)) / rowCount
  const uniformWidth = (space.width - gap * (maxColumns - 1)) / maxColumns

  const sized = rows.map((columns) => {
    let width = uniform ? uniformWidth : (space.width - gap * (columns - 1)) / columns
    let height = rowHeight
    const aspect = transpose ? height / width : width / height
    // In a transposed space width and height swap roles.
    if (aspect > MAX_ASPECT) {
      if (transpose) height = width * MAX_ASPECT
      else width = height * MAX_ASPECT
    } else if (aspect < MIN_ASPECT) {
      if (transpose) width = height / MIN_ASPECT
      else height = width / MIN_ASPECT
    }
    return { columns, width, height }
  })

  // Center the whole block vertically, each row horizontally.
  const totalHeight = sized.reduce((sum, row) => sum + row.height, 0) + gap * (rowCount - 1)
  let y = space.y + (space.height - totalHeight) / 2
  const rects: Rect[] = []
  for (const row of sized) {
    const rowWidth = row.columns * row.width + gap * (row.columns - 1)
    let x = space.x + (space.width - rowWidth) / 2
    for (let i = 0; i < row.columns; i++) {
      rects.push({ x, y, width: row.width, height: row.height })
      x += row.width + gap
    }
    y += row.height + gap
  }

  if (!transpose) return rects.map(round)
  return rects.map((r) =>
    round({
      x: area.x + (r.y - space.y),
      y: area.y + (r.x - space.x),
      width: r.height,
      height: r.width,
    }),
  )
}

/** Main stage plus a strip: along the bottom in portrait, down the right side when wide. */
function pinnedRects(count: number, area: Rect, gap: number): { stage: Rect; thumbs: Rect[] } {
  const narrow = area.width < area.height
  const thumbs: Rect[] = []
  if (narrow) {
    const width = Math.min(112, (area.width - gap * (count - 1)) / count)
    const height = Math.min(width * (4 / 3), area.height * 0.22)
    const stripWidth = count * width + gap * (count - 1)
    let x = area.x + (area.width - stripWidth) / 2
    const y = area.y + area.height - height
    for (let i = 0; i < count; i++, x += width + gap) thumbs.push(round({ x, y, width, height }))
    return { stage: round({ ...area, height: area.height - height - gap }), thumbs }
  }
  const height = Math.min(area.height * 0.3, (area.height - gap * (count - 1)) / count)
  const width = Math.min(height * (4 / 3), area.width * 0.24)
  const stripHeight = count * height + gap * (count - 1)
  const x = area.x + area.width - width
  let y = area.y + (area.height - stripHeight) / 2
  for (let i = 0; i < count; i++, y += height + gap) thumbs.push(round({ x, y, width, height }))
  return { stage: round({ ...area, width: area.width - width - gap }), thumbs }
}

function round(r: Rect): Rect {
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
}
