// DCP во всех чатах (#1127): плагин обрезки контекста едет в сборке рядом с бинарём Buff Code
// и подключается сам; настройки по умолчанию — те же пороги, что на облачной машине (#248).
import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { BuffDcp } from "../../src/buff/dcp"

describe("the bundled context-pruning plugin", () => {
  test("sits in its own folder next to the running executable", () => {
    expect(BuffDcp.bundledPath("/home/dev/.local/bin/buff")).toBe("/home/dev/.local/bin/buff-plugins/dcp")
  })

  test("is found only when the build put it there", () => {
    const at = "/opt/buff/buff-plugins/dcp"
    expect(BuffDcp.locate({ execPath: "/opt/buff/buff", env: {}, exists: (file) => file === at })).toBe(at)
    expect(BuffDcp.locate({ execPath: "/opt/buff/buff", env: {}, exists: () => false })).toBeUndefined()
  })

  test("a run from source names the folder through the environment", () => {
    const env = { BUFF_DCP_PLUGIN: "/src/buff-plugins/dcp" }
    expect(BuffDcp.locate({ execPath: "/usr/bin/bun", env, exists: (file) => file === env.BUFF_DCP_PLUGIN })).toBe(
      env.BUFF_DCP_PLUGIN,
    )
  })

  test("goes first, so a configuration line can still remove it", () => {
    const user = { type: "add" as const, target: "some-plugin", options: {} }
    expect(BuffDcp.withBundled([user], "/opt/buff/buff-plugins/dcp")).toEqual([
      { type: "add", target: "/opt/buff/buff-plugins/dcp", options: {} },
      user,
    ])
    expect(BuffDcp.withBundled([user], undefined)).toEqual([user])
  })

  // #1145: длина сообщения человека, сохраняемого при сжатии дословно, — из настроек Buff Code.
  test("carries the length of the person's messages kept word for word in its options", () => {
    expect(BuffDcp.withBundled([], "/opt/buff/buff-plugins/dcp", { userMessageTokens: 500 })).toEqual([
      { type: "add", target: "/opt/buff/buff-plugins/dcp", options: { userMessageTokens: 500 } },
    ])
  })

  // Конфигурации служб (пайплайн, «Спросить», прежний образ облачной машины) сами объявляют плагин.
  test("steps aside when the configuration already names the plugin — one copy, never two", () => {
    for (const target of ["@tarquinen/opencode-dcp@3.2.0", "/opt/buff-plugins/node_modules/@tarquinen/opencode-dcp"]) {
      const declared = { type: "add" as const, target, options: {} }
      expect(BuffDcp.withBundled([declared], "/opt/buff/buff-plugins/dcp")).toEqual([declared])
    }
    const removed = { type: "remove" as const, target: "@tarquinen/opencode-dcp" }
    expect(BuffDcp.withBundled([removed], "/opt/buff/buff-plugins/dcp")).toHaveLength(2)
  })
})

describe("the built-in summarising compaction", () => {
  test("stays the backstop at 90% of the window while the plugin is shipped", () => {
    expect(BuffDcp.backstopPercent("/opt/buff/buff-plugins/dcp")).toBe(90)
    expect(BuffDcp.backstopPercent(undefined)).toBeUndefined()
  })
})

describe("the default settings of the plugin", () => {
  test("prune between 60% and 75% of the model's window, silently and without asking", () => {
    const settings = JSON.parse(BuffDcp.defaultSettings())
    expect(settings.enabled).toBe(true)
    expect(settings.autoUpdate).toBe(false)
    expect(settings.pruneNotification).toBe("off")
    expect(settings.compress).toMatchObject({ permission: "allow", minContextLimit: "60%", maxContextLimit: "75%" })
  })

  // #1145: задачи, которые человек ставил одну за другой, переживают сжатие дословно.
  test("keep the person's messages word for word through a compression", () => {
    expect(JSON.parse(BuffDcp.defaultSettings()).compress.protectUserMessages).toBe(true)
  })

  // Команды плагина (/dcp, /dcp-compress) и их вывод — только на английском; в списке команд их нет.
  test("keep the plugin's own slash commands out of the command list", () => {
    expect(JSON.parse(BuffDcp.defaultSettings()).commands).toEqual({ enabled: false })
  })

  // #1142: пороги 20–50% оказались слишком низкими. Файл, который мы же и записали прежними
  // значениями по умолчанию, получает новые; файл с правками человека остаётся как есть.
  test("a file holding our earlier defaults is brought to the current ones", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "buff-dcp-"))
    const file = path.join(directory, BuffDcp.SETTINGS_FILE)
    for (const earlier of BuffDcp.EARLIER_DEFAULTS) {
      writeFileSync(file, earlier)
      expect(BuffDcp.ensureSettings(directory)).toBe(true)
      expect(readFileSync(file, "utf8")).toBe(BuffDcp.defaultSettings())
    }
    expect(BuffDcp.EARLIER_DEFAULTS[0]).toContain('"minContextLimit": "20%"')
    expect(BuffDcp.EARLIER_DEFAULTS[1]).toContain('"minContextLimit": "60%"')
    expect(BuffDcp.EARLIER_DEFAULTS[1]).not.toContain("protectUserMessages")
    expect(BuffDcp.ensureSettings(directory)).toBe(false)
  })

  test("are written once; a file the person already has is left alone", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "buff-dcp-"))
    const file = path.join(directory, "nested", BuffDcp.SETTINGS_FILE)
    expect(BuffDcp.ensureSettings(path.dirname(file))).toBe(true)
    expect(readFileSync(file, "utf8")).toBe(BuffDcp.defaultSettings())
    writeFileSync(file, '{ "enabled": false }')
    expect(BuffDcp.ensureSettings(path.dirname(file))).toBe(false)
    expect(readFileSync(file, "utf8")).toBe('{ "enabled": false }')
  })
})

// #1161: плагин метит каждое сообщение истории номером в конце (`@4@`), а модель, видя, что все её
// прошлые ответы так кончаются, дописывает номер и в новый ответ — он сохранялся и показывался в
// чате. Сам плагин чистит только ответы API Responses; у моделей через chat completions — ничего.
describe("a reply that echoes the plugin's markers", () => {
  test("loses the marker at its end", () => {
    expect(BuffDcp.withoutEchoedTags("Токио, Пекин, Дели.\n\n@4@")).toBe("Токио, Пекин, Дели.")
    expect(BuffDcp.withoutEchoedTags("Итог.\n@b2@")).toBe("Итог.")
    expect(BuffDcp.withoutEchoedTags("Итог.\n@12@ [high]\n")).toBe("Итог.")
    expect(BuffDcp.withoutEchoedTags("Итог.\n@13@\n@14@")).toBe("Итог.")
    expect(BuffDcp.withoutEchoedTags("Итог.\n@blocked@")).toBe("Итог.")
  })

  test("loses a retold reminder of the plugin at its end", () => {
    expect(
      BuffDcp.withoutEchoedTags("Готово.\n<dcp-system-reminder>Context is full, compress now.</dcp-system-reminder>"),
    ).toBe("Готово.")
  })

  test("keeps everything that is the person's or the model's own text", () => {
    for (const text of [
      "Пишите на team@example.com",
      "Метка @4@ стоит в середине, а ответ идёт дальше.",
      "Обычный ответ без меток.",
      "",
    ])
      expect(BuffDcp.withoutEchoedTags(text)).toBe(text)
  })
})
