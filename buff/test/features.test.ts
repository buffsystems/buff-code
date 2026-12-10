// Сторож выключенных функций. Падает после подъёма апстрима, если пункт, убранный решением
// владельца, вернулся в интерфейс: каждое место, где апстрим его показывает, обязано
// спрашивать BuffFeatures.
import { test, expect } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..", "..")
const read = (p: string) => readFileSync(join(root, p), "utf8")

/** Строка с меткой и её окрестность — условие показа стоит рядом с пунктом. */
function guardedBy(file: string, mark: string, guard: string) {
  const lines = read(file).split("\n")
  const hits = lines.flatMap((line, index) => (line.includes(mark) ? [index] : []))
  expect(hits.length).toBeGreaterThan(0)
  for (const index of hits) expect(lines.slice(Math.max(0, index - 5), index + 2).join("\n")).toContain(guard)
}

test("экспорт и импорт сессии убраны из десктопа (#468)", () => {
  const guard = "BuffFeatures.sessionTransfer"
  guardedBy("packages/app/src/home/sessions/view.tsx", "props.onExportSession(", guard)
  guardedBy("packages/app/src/session/timeline/message-timeline.tsx", "props.action.export(", guard)
  guardedBy("packages/app/src/session/commands/use-session-commands.tsx", 'id: "session.export"', guard)
  guardedBy("packages/app/src/session/files/session-context-tab.tsx", "onClick={exportSession}", guard)
  guardedBy("packages/app/src/home/projects/controller.tsx", "canImportSession:", guard)
})

// Выгрузку чата в Markdown/PDF консоли вернули намеренно (#1122, `/export`); убранными остаются
// команды `buff export` и `buff import` — перенос сессии файлом.
test("перенос сессии файлом убран из консоли (#468)", () => {
  const commands = read("packages/cli/src/commands/commands.ts")
  expect(commands).not.toContain('Spec.make("export"')
  expect(commands).not.toContain('Spec.make("import"')
})

// Встроенный браузер (tools.browser.*) работал только при открытом окне, в чатах отказывал всегда,
// а его описание шло модели в каждом запросе. Работу с браузером несёт tools.chrome.*.
test("встроенный браузер убран из сборки целиком (#1124)", () => {
  expect(existsSync(join(root, "packages/plugin-browser"))).toBe(false)
  expect(read("packages/core/src/plugin/internal.ts")).not.toContain("BrowserPlugin")
  for (const name of readdirSync(join(root, "packages"))) {
    const manifest = join("packages", name, "package.json")
    if (existsSync(join(root, manifest))) expect(read(manifest)).not.toContain("plugin-browser")
  }
  for (const gone of [
    "packages/app/src/session/browser",
    "packages/app/src/runtime/platform/browser-pane.ts",
    "packages/app-react/src/session/panes/browser",
    "packages/desktop/src/main/browser",
    "packages/desktop/src/main/browser-pane.ts",
    "packages/desktop/src/main/browser-chromium.ts",
  ])
    expect(existsSync(join(root, gone))).toBe(false)
})
