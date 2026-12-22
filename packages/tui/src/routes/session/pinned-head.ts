import { type Renderable, ScrollBoxRenderable } from "@opentui/core"

/**
 * Buff (#1216): где стоит строка раскрытой группы, пока её шаги прокручиваются: на своём месте,
 * затем у верхнего края ленты, затем у нижнего края группы. Все величины — в строках ленты.
 */
export function pinnedShift(input: { scrollTop: number; top: number; height: number; head: number }) {
  return Math.max(0, Math.min(input.scrollTop - input.top, input.height - input.head))
}

function scrollOf(node: Renderable): ScrollBoxRenderable | undefined {
  for (let at = node.parent; at; at = at.parent) if (at instanceof ScrollBoxRenderable) return at
  return undefined
}

/**
 * Закреплённая строка раскрываемой группы: `group` — вся группа, `head` — её строка. `place` ставит
 * строку на место перед каждой отрисовкой группы, `fold` перед сворачиванием возвращает ленту к
 * строке — иначе после сворачивания лента осталась бы далеко под ней.
 */
export function createPinnedHead(expanded: () => boolean) {
  let group: Renderable | undefined
  let head: Renderable | undefined
  const measure = () => {
    if (!group || !head || group.isDestroyed) return undefined
    const scroll = scrollOf(group)
    if (!scroll) return undefined
    const top = group.y - scroll.content.y
    return {
      scroll,
      top,
      shift: pinnedShift({ scrollTop: scroll.scrollTop, top, height: group.height, head: head.height }),
    }
  }
  return {
    group: (node: Renderable) => (group = node),
    head: (node: Renderable) => (head = node),
    place: () => {
      if (head) head.translateY = expanded() ? (measure()?.shift ?? 0) : 0
    },
    fold: () => {
      const at = measure()
      if (at && at.shift > 0) at.scroll.scrollTo(at.top)
    },
  }
}
