/**
 * Имя продукта в интерфейсе десктопа (#398). Переводы приходят от апстрима — в каждом из ~50
 * языков десятки строк с «OpenCode». Править их по файлам — конфликт при каждом подъёме
 * апстрима, поэтому имя подставляется при загрузке словаря. Уведомление о товарном знаке
 * говорит об OpenCode, а не о нас, и остаётся как есть.
 *
 * OpenCode Zen, OpenCode Go и OpenCode Console — сторонние сервисы апстрима (#1176): они в продукте
 * есть и зовутся своими именами. Где апстрим пишет о них просто «OpenCode» (ключи `ZEN`), сервис
 * называется полностью, чтобы его не путали с нашим продуктом.
 */

const KEEP: ReadonlySet<string> = new Set(["settings.about.trademark"])
const ZEN: ReadonlySet<string> = new Set(["dialog.model.unpaid.freeModels.title", "sidebar.gettingStarted.line1"])

// «OpenCode» как имя продукта: не часть имени сервиса апстрима.
const OURS = /OpenCode(?! (?:Zen|Go|Console)\b)/g

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/OpenCode Desktop/g, "Buff Code"],
  [/\ban OpenCode\b(?! (?:Zen|Go|Console)\b)/g, "a Buff Code"],
  [OURS, "Buff Code"],
  [/\bopencode pair\b/g, "buff pair"],
  // Переменные скрипта запуска рабочего дерева (#1176): ядро отдаёт их под именем Buff.
  [/\$OPENCODE_WORKTREE_/g, "$BUFF_WORKTREE_"],
]

const brand = (key: string, text: string) =>
  ZEN.has(key)
    ? text.replace(OURS, "OpenCode Zen")
    : RULES.reduce((out, [pattern, name]) => out.replace(pattern, name), text)

export function brandDictionary<T extends Record<string, string>>(dict: T): T {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(dict))
    out[key] = KEEP.has(key) || typeof value !== "string" ? value : brand(key, value)
  return out as T
}

/** В Buff Code — только модели организации (#377): «свой OpenAI-совместимый провайдер»
 *  в окне подключения не предлагается. Список провайдеров ядро уже сузило до Buff. */
export const OFFER_CUSTOM_PROVIDER = false
