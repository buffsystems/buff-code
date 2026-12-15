// Сборка плагина обрезки контекста (#1127): каталоги opencode в нём переименованы в каталоги Buff.
import { describe, expect, test } from "bun:test"
import {
  adapt,
  CHANGES,
  chatWindow,
  inputWindow,
  notice,
  plainText,
  relocate,
  userMessageTokens,
  verbatimUserText,
} from "../script/dcp"

const upstream = CHANGES.map((change) => `before ${change.from} after`).join("\n")

describe("the Buff build of the context-pruning plugin", () => {
  test("moves the plugin's global folders from opencode to buff", () => {
    const built = adapt(upstream)
    expect(built).not.toContain('"opencode"')
    expect(built).toContain('join(homedir(), ".config", "buff")')
    expect(built).toContain('(configHome, "buff", "logs", "dcp")')
    // Проценты порогов — от окна модели на момент запроса, а не от заглушки «200 тыс.».
    expect(built).toContain("(await ctx.model.list()).data.find(")
  })

  // Команда оболочки отдаёт два текстовых куска (вывод и код выхода). Плагин считал текстом только
  // результат из одного куска: сообщения с командами оставались без меток и подсказок, и сжимать
  // модели было нечего (#1127).
  test("reads a tool result made of several text pieces as one text, the way the model receives it", () => {
    expect(
      plainText([
        { type: "text", text: "row 1\nrow 2\n" },
        { type: "text", text: "Command exited with code 0." },
      ]),
    ).toBe("row 1\nrow 2\n\nCommand exited with code 0.")
    expect(plainText([{ type: "text", text: "only" }])).toBe("only")
  })

  test("leaves a result with a picture, an empty one and a non-list as they are", () => {
    expect(
      plainText([
        { type: "text", text: "a" },
        { type: "media", data: "…" },
      ]),
    ).toBeUndefined()
    expect(plainText([])).toBeUndefined()
    expect(plainText({ type: "json", value: 1 })).toBeUndefined()
    expect(plainText(undefined)).toBeUndefined()
  })

  test("the built plugin carries that reading into the request view and into the stored history", () => {
    const built = adapt(upstream)
    expect(built.split("function plainText(").length - 1).toBe(1)
    expect(built).toContain('result?.result.type === "content" ? plainText(result.result.value) ?? result.result')
    expect(built).toContain("return plainText(content) ?? structuredClone(content);")
    // Вписанная в сборку функция — та же, что проверена выше.
    const inlined = new Function(`${built.slice(built.indexOf("function plainText("))}\nreturn plainText`)()
    expect(
      inlined([
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ]),
    ).toBe("a\nb")
  })

  // У чата может быть своё окно контекста меньше окна модели (#836): встроенное сжатие считает от
  // него. Плагин считал проценты от окна модели и при окне чата 64 тыс. на модели в 1 млн молчал.
  test("counts the thresholds from the chat's own window when it is narrower than the model's", () => {
    expect(chatWindow(1_048_576, 64_000)).toBe(64_000)
    expect(chatWindow(200_000, 500_000)).toBe(200_000)
    expect(chatWindow(200_000, undefined)).toBe(200_000)
    expect(chatWindow(200_000, 0)).toBe(200_000)
    // #1142: окно модели — её вход, если он уже окна.
    expect(inputWindow({ context: 400_000, input: 272_000 })).toBe(272_000)
    expect(inputWindow({ context: 200_000 })).toBe(200_000)
    expect(inputWindow({ context: 200_000, input: 0 })).toBe(200_000)
    expect(inputWindow(undefined)).toBeUndefined()
    expect(chatWindow(undefined, 64_000)).toBeUndefined()
  })

  test("the built plugin asks for the chat's window on every request", () => {
    const built = adapt(upstream)
    expect(built.split("function chatWindow(").length - 1).toBe(1)
    expect(built.split("function inputWindow(").length - 1).toBe(1)
    expect(built).toContain("state.modelContextLimit = chatWindow(inputWindow((await ctx.model.list())")
    expect(built).toContain("?.limit) ?? limits.get(")
    expect(built).toContain(", session2.limit?.context);")
  })

  // #1145: сжатие сохраняет сообщения человека дословно — задачи, поставленные одна за другой, не
  // теряются в пересказе. Служебные сообщения (вывод команд, отчёты помощников, смена каталога) в
  // этот список не идут, а длинное сообщение обрезается по настройке.
  test("keeps only the person's own messages word for word, cut at the configured length", () => {
    expect(verbatimUserText("user", "fix the login", 2000)).toBe("fix the login")
    for (const entry of ["synthetic", "skill", "shell", "location-switched", undefined])
      expect(verbatimUserText(entry, "service text", 2000)).toBeUndefined()
    const long = "x".repeat(10_000)
    const kept = verbatimUserText("user", long, 100)!
    expect(kept.startsWith("x".repeat(400))).toBe(true)
    expect(kept.length).toBeLessThan(500)
    expect(kept).toContain("cut")
  })

  test("reads the length from the plugin's options, two thousand tokens by default", () => {
    expect(userMessageTokens({ userMessageTokens: 500 })).toBe(500)
    expect(userMessageTokens({})).toBe(2000)
    expect(userMessageTokens({ userMessageTokens: 0 })).toBe(2000)
    expect(userMessageTokens({ userMessageTokens: "5" })).toBe(2000)
    expect(userMessageTokens(undefined)).toBe(2000)
  })

  test("the built plugin protects the person's messages with that filter and length", () => {
    const built = adapt(upstream)
    for (const name of ["function verbatimUserText(", "function userMessageTokens(", "let buffUserMessageTokens"])
      expect(built.split(name).length - 1).toBe(1)
    expect(built).toContain("buffEntry: entry?.type")
    expect(built).toContain("verbatimUserText(message.info.buffEntry, part.text, buffUserMessageTokens)")
    expect(built).toContain("buffUserMessageTokens = userMessageTokens(ctx.options);")
    const inlined = new Function(`${built.slice(built.indexOf("function plainText("))}\nreturn userMessageTokens`)()
    expect(inlined({})).toBe(2000)
  })

  test("stops when a new plugin version no longer has the text to replace", () => {
    expect(() => adapt("nothing to replace here")).toThrow("нужна ровно одна")
    expect(() => adapt(upstream + upstream)).toThrow("найдена 2 раз")
  })

  // Сборщик вписывает в код каталог машины сборки; на машине человека его нет, и счётчик токенов
  // не находил свой wasm — плагин не загружался вовсе.
  test("looks for the tokenizer next to the built file, not in the build machine's folders", () => {
    const built = relocate(
      'var __dirname = "/build/.cache/dcp/3.2.2/node_modules/tiktoken/lite";\nrest',
      "/build/.cache/dcp/3.2.2",
    )
    expect(built).toBe("var __dirname = import.meta.dirname;\nrest")
    expect(() => relocate('var other = "/build/.cache/dcp/3.2.2/x";', "/build/.cache/dcp/3.2.2")).toThrow(
      "каталог машины сборки",
    )
  })

  test("states the upstream version, the licence and every change next to the build", () => {
    const text = notice("3.2.2")
    expect(text).toContain("@tarquinen/opencode-dcp 3.2.2")
    expect(text).toContain("AGPL-3.0-or-later")
    for (const change of CHANGES) expect(text).toContain(change.what)
  })
})
