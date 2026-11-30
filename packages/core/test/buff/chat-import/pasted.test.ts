import { describe, expect, test } from "bun:test"
import { ChatImportPasted } from "../../../src/buff/chat-import/index"

describe("ответ старого сервиса — заметками (#973)", () => {
  const prompt = "Что включить:\n- сохранённые воспоминания обо мне;\n"
  test("список, нумерация, жирный текст; без заголовков, повторов и строк промпта", () => {
    expect(
      ChatImportPasted.pastedNotes(
        "## О вас\n- **Работает педиатром в Казани**\n2. Предпочитает краткость\n- сохранённые воспоминания обо мне;\n- Работает педиатром в Казани\n```",
        [prompt],
      ),
    ).toEqual(["Работает педиатром в Казани", "Предпочитает краткость"])
  })
  test("«Ничего не сохранено» — не заметка", () => {
    expect(ChatImportPasted.pastedNotes("- Ничего не сохранено", [])).toEqual([])
    expect(ChatImportPasted.pastedNotes("- Nothing saved.", [])).toEqual([])
  })
})
