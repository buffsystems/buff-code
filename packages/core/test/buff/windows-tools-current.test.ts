// Набор для Windows (#1135) в выборе оболочки и окружении команд: модель — в bash, настройка главнее,
// терминал человека — как был; без записанного состояния (не Windows) не меняется ничего.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import path from "path"
import { WindowsToolsCurrent } from "@opencode/core/buff/windows-tools/current"
import { ShellSelect } from "@opencode/core/shell/select"

const clean = () => {
  WindowsToolsCurrent.set(undefined)
  ShellSelect.resolve.reset()
}
// Состояние одно на процесс: служба, поднятая другим файлом, могла записать своё (#1218).
beforeEach(clean)
afterEach(clean)

describe("без состояния набора (не Windows, набор не вшит)", () => {
  test("ни bash, ни PATH не меняются", () => {
    const env = { PATH: "/usr/bin" }
    expect(WindowsToolsCurrent.bash()).toBeUndefined()
    expect(WindowsToolsCurrent.env(env)).toBe(env)
  })
})

describe("выбор оболочки для команд модели", () => {
  // Настоящий исполняемый файл вместо bash.exe: выбор проверяет, что файл есть.
  const bash = process.execPath

  test("bash набора — для команд модели", () => {
    WindowsToolsCurrent.set({ found: { gitbash: bash }, installed: {} })
    expect(ShellSelect.resolve({ priority: "compat" })).toBe(bash)
  })

  test("оболочка из настроек главнее", () => {
    WindowsToolsCurrent.set({ found: { gitbash: bash }, installed: {} })
    expect(ShellSelect.resolve({ priority: "compat" }, "sh")).not.toBe(bash)
  })

  test("терминал человека и его хуки — при прежнем выборе", () => {
    WindowsToolsCurrent.set({ found: { gitbash: bash }, installed: {} })
    expect(ShellSelect.resolve({ priority: "config" })).toBe(ShellSelect.environment())
  })

  test("пропавший файл bash — прежний выбор, а не ошибка запуска", () => {
    WindowsToolsCurrent.set({ found: { gitbash: path.join(path.dirname(bash), "нет-такого-bash.exe") }, installed: {} })
    expect(ShellSelect.resolve({ priority: "compat" })).toBe(ShellSelect.environment(undefined, { compatible: true }))
  })
})

test("окружение команды получает наши каталоги, изменения слышны", () => {
  const heard: number[] = []
  const stop = WindowsToolsCurrent.watch(() => heard.push(1))
  WindowsToolsCurrent.set({ found: {}, installed: { utils: "D:\\buff\\windows-tools\\utils-cccccccccccc" } })
  stop()
  WindowsToolsCurrent.set(undefined)
  expect(heard).toEqual([1])
  WindowsToolsCurrent.set({ found: {}, installed: { utils: "D:\\buff\\windows-tools\\utils-cccccccccccc" } })
  expect(WindowsToolsCurrent.env({ Path: "C:\\Windows" })).toEqual({
    Path: "C:\\Windows;D:\\buff\\windows-tools\\utils-cccccccccccc",
  })
})
