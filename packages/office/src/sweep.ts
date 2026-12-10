export * as OfficeSweep from "./sweep.js"

import { OfficePackage } from "./package.js"

/**
 * Убрать из пакета части, до которых не дойти по связям от корня (`_rels/.rels`): удалённые
 * слайды, их заметки, картинки и диаграммы, на которые больше никто не ссылается, — вместе с их
 * файлами связей и записями в `[Content_Types].xml`. Возвращает удалённые части.
 */
export async function sweep(pkg: OfficePackage.Package): Promise<string[]> {
  const reachable = new Set<string>(["[Content_Types].xml", "_rels/.rels"])
  const queue = ["_rels/.rels"]
  while (queue.length) {
    const rels = queue.shift()!
    if (!pkg.has(rels)) continue
    const source = rels === "_rels/.rels" ? "" : rels.replace(/_rels\/([^/]+)\.rels$/, "$1")
    for (const rel of OfficePackage.relationships(await pkg.text(rels))) {
      if (rel.external) continue
      const target = OfficePackage.resolve(source || "/", rel.target)
      if (reachable.has(target) || !pkg.has(target)) continue
      reachable.add(target)
      const own = OfficePackage.relsOf(target)
      if (pkg.has(own)) {
        reachable.add(own)
        queue.push(own)
      }
    }
  }
  const removed = pkg.parts().filter((part) => !reachable.has(part))
  for (const part of removed) pkg.remove(part)
  if (removed.length) {
    const types = await pkg.text("[Content_Types].xml")
    pkg.put(
      "[Content_Types].xml",
      types.replace(/<Override\b[^>]*\/>/g, (tag) => {
        const part = OfficePackage.normalize(OfficePackage.attribute(tag, "PartName") ?? "")
        return removed.includes(part) ? "" : tag
      }),
    )
  }
  return removed
}
