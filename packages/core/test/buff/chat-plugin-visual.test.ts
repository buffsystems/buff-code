// Встроенная свободная визуализация (#990): тот же механизм, что у плагинов человека, те же
// проверки формата; блок `visual` — фрагмент HTML, который модель пишет прямо в ответе.
import { describe, expect, test } from "bun:test"
import vm from "node:vm"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import { BuffChatPluginStore } from "../../src/buff/chat-plugin"
import { BuffChatPluginBuiltin } from "../../src/buff/chat-plugin/builtin/index"

const { visual } = BuffChatPluginBuiltin
const entry = BuffChatPluginStore.load(visual.id, "builtin", visual.files)

/** Консольный текст плагина, исполненный, как его исполняет консоль: отдельный контекст. */
const consoleText = (block: string, width = 60) => {
  const context = vm.createContext({})
  vm.runInContext(visual.files["text.js"]!, context)
  return vm.runInContext(`text(${JSON.stringify(block)}, { width: ${width} })`, context) as string
}

describe("the built-in visual plugin", () => {
  test("is a whole plugin by the same rules as a person's own, beside the charts", () => {
    expect(entry.problem).toBeUndefined()
    expect(entry.blocks).toEqual(["visual"])
    expect(entry.text).toBe(true)
    expect(entry.examples.toSorted()).toEqual(["compare", "cycle", "widget"])
    expect(entry.description.length).toBeLessThanOrEqual(BuffChatPlugin.LIMITS.descriptionChars)
    expect(BuffChatPluginBuiltin.all.map((plugin) => plugin.id)).toEqual(["charts", "visual"])
    // No block of its own clashes with the charts': each block has one owner.
    const entries = BuffChatPluginBuiltin.all.map((plugin) => ({
      ...BuffChatPluginStore.load(plugin.id, "builtin", plugin.files),
      enabled: true,
    }))
    expect(BuffChatPlugin.owners(entries)).toEqual({ chart: "charts", visual: "visual" })
  })
  test("every example is one `visual` block, as the model writes it in a chat", () => {
    for (const name of entry.examples) {
      const example = BuffChatPlugin.exampleOf(visual.files[`examples/${name}.md`]!)
      expect(example?.block).toBe("visual")
      expect(example?.text.trim().length).toBeGreaterThan(0)
    }
  })
  test("its view paints nothing of its own and runs the fragment's scripts only once it is whole", () => {
    const view = visual.files["view.html"]!
    // Comments name issues (#990): only the code is checked for a colour.
    expect(view.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(view).toContain("if (!block.complete)")
    expect(view).toContain("withoutScripts")
    expect(BuffChatPlugin.webAddresses(view)).toEqual([])
  })
  test("the model's guide is short: loaded only when a visual is drawn", () => {
    expect(visual.files["GUIDE.md"]!.length).toBeLessThan(12_000)
  })
  test("the console shows the words of the visual, without its markup", () => {
    const block =
      "<style>.a{color:red}</style><h3>Plan</h3><ul><li>One &amp; two</li><li>Three</li></ul><script>boom()</script>"
    expect(consoleText(block)).toBe("Plan\n• One & two\n• Three")
    expect(consoleText("<div>" + "word ".repeat(30) + "</div>", 20).split("\n").every((line) => line.length <= 20)).toBe(
      true,
    )
    expect(consoleText("<svg><rect/></svg>")).toBe("◇")
  })
})
