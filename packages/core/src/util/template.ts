export * as Template from "./template.js"

/**
 * Тексты для модели лежат в файлах-шаблонах; код только подставляет параметры (#1137).
 * `{{имя}}` заменяется значением за один проход: подставленное само шаблоном не считается.
 */
export function fill(template: string, params: Readonly<Record<string, string>> = {}): string {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => params[name] ?? whole)
}

const HEADING = /^=== ([\w-]+) ===$/

/**
 * Файл с несколькими короткими текстами: строка `=== имя ===` открывает текст, он идёт до
 * следующей такой строки. Пустые строки по краям текста не считаются.
 */
export function sections(file: string): Readonly<Record<string, string>> {
  const found: Record<string, string[]> = {}
  let current: string[] | undefined
  for (const line of file.split("\n")) {
    const name = HEADING.exec(line)?.[1]
    if (name) current = found[name] = []
    else current?.push(line)
  }
  return Object.fromEntries(Object.entries(found).map(([name, lines]) => [name, lines.join("\n").trim()]))
}

/** Текст раздела с подставленными параметрами; раздела нет — ошибка сборки, а не пустая строка. */
export function section(all: Readonly<Record<string, string>>, name: string) {
  const text = all[name]
  if (text === undefined) throw new Error(`No template section: ${name}`)
  return (params?: Readonly<Record<string, string>>) => fill(text, params)
}
