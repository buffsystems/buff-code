// Инструменты командной строки для Windows (#1135): что качать, что модели запускать, что добавить в PATH.
import { describe, expect, test } from "bun:test"
import path from "path"
import { WindowsToolsPlan } from "@opencode/core/buff/windows-tools/plan"

const ROOT = path.join("/Users/Иван Петров/.local/share/buff", "windows-tools")
const pin = (file: string, sha256: string) => ({ file, sha256, size: 10 })
const PINS = {
  base: "https://buff.systems/downloads/0.41.0",
  components: {
    git: pin("buff-windows-tools-x64-git.tar.zst", "a".repeat(64)),
    python: pin("buff-windows-tools-x64-python.tar.zst", "b".repeat(64)),
    utils: pin("buff-windows-tools-x64-utils.tar.zst", "c".repeat(64)),
  },
}
const OURS = {
  git: path.join(ROOT, "git-aaaaaaaaaaaa"),
  python: path.join(ROOT, "python-bbbbbbbbbbbb"),
  utils: path.join(ROOT, "utils-cccccccccccc"),
}

describe("вшитые архивы", () => {
  test("без них (не Windows, запуск из исходников) набор выключен", () => {
    expect(WindowsToolsPlan.pins(undefined)).toBeUndefined()
    expect(WindowsToolsPlan.pins("")).toBeUndefined()
    expect(WindowsToolsPlan.pins(JSON.stringify({ ...PINS, components: { git: PINS.components.git } }))).toBeUndefined()
  })

  test("читаются из строки сборки", () => {
    expect(WindowsToolsPlan.pins(JSON.stringify(PINS))).toEqual(PINS)
  })

  test("каталог части назван по сумме — новая версия ложится рядом со старой", () => {
    expect(WindowsToolsPlan.directory(ROOT, "git", PINS.components.git)).toBe(OURS.git)
  })

  test("сначала адрес витрины, затем наш реестр в обход GitHub", () => {
    expect(WindowsToolsPlan.urls(PINS, PINS.components.python)).toEqual([
      "https://buff.systems/downloads/0.41.0/buff-windows-tools-x64-python.tar.zst",
      "https://buff.systems/downloads/0.41.0/buff-windows-tools-x64-python.tar.zst?from=mirror",
    ])
  })
})

describe("своё человека главнее", () => {
  test("чистая Windows: нужно всё", () => {
    expect(WindowsToolsPlan.needed({})).toEqual(["git", "python", "utils"])
  })

  test("свой Git Bash — часть git не качается; bash для модели — его", () => {
    const found = { gitbash: "C:\\Program Files\\Git\\bin\\bash.exe" }
    expect(WindowsToolsPlan.needed(found)).toEqual(["python", "utils"])
    expect(WindowsToolsPlan.bash(found, OURS)).toBe(found.gitbash)
  })

  test("свои Git Bash, Python, jq и zip — не качается ничего", () => {
    expect(
      WindowsToolsPlan.needed({
        gitbash: "C:\\Git\\bin\\bash.exe",
        python: "C:\\Py\\python.exe",
        jq: "C:\\jq.exe",
        zip: "C:\\zip.exe",
      }),
    ).toEqual([])
  })

  test("jq есть, zip нет — utils нужна", () => {
    expect(
      WindowsToolsPlan.needed({ gitbash: "C:\\Git\\bin\\bash.exe", python: "C:\\Py\\python.exe", jq: "C:\\jq.exe" }),
    ).toEqual(["utils"])
  })

  test("заглушка Microsoft Store — не Python", () => {
    const stub = "C:\\Users\\Иван\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe"
    expect(WindowsToolsPlan.storeStub(stub)).toBe(true)
    expect(WindowsToolsPlan.real(stub)).toBeUndefined()
    expect(WindowsToolsPlan.real("C:\\Python314\\python.exe")).toBe("C:\\Python314\\python.exe")
  })

  test("без Git Bash и до готовности нашего bash нет — команды идут как раньше", () => {
    expect(WindowsToolsPlan.bash({}, {})).toBeUndefined()
    expect(WindowsToolsPlan.bash({}, OURS)).toBe(path.join(OURS.git, "bin/bash.exe"))
  })

  test("своё, появившееся после нашей установки, вытесняет наше", () => {
    expect(WindowsToolsPlan.used({ python: "C:\\Py\\python.exe" }, OURS)).toEqual({ git: OURS.git, utils: OURS.utils })
  })
})

describe("PATH команд", () => {
  test("наш Python — в начало (раньше заглушки магазина), git и утилиты — в конец", () => {
    const entries = WindowsToolsPlan.pathEntries({}, OURS)
    expect(entries).toEqual({
      first: [OURS.python, path.join(OURS.python, "Scripts")],
      last: [path.join(OURS.git, "cmd"), OURS.utils],
    })
    const env = WindowsToolsPlan.withPath(
      { Path: "C:\\Windows\\system32;C:\\Users\\Иван\\AppData\\Local\\Microsoft\\WindowsApps", HOME: "x" },
      entries,
    )
    expect(env.Path).toBe(
      [
        OURS.python,
        path.join(OURS.python, "Scripts"),
        "C:\\Windows\\system32",
        "C:\\Users\\Иван\\AppData\\Local\\Microsoft\\WindowsApps",
        path.join(OURS.git, "cmd"),
        OURS.utils,
      ].join(";"),
    )
    expect(env.HOME).toBe("x")
  })

  test("имя переменной в любом регистре правится на месте, вторая не заводится", () => {
    const env = WindowsToolsPlan.withPath({ PATH: "C:\\bin" }, { first: [], last: ["D:\\tools"] })
    expect(env).toEqual({ PATH: "C:\\bin;D:\\tools" })
  })

  test("уже стоящий каталог не повторяется", () => {
    const env = WindowsToolsPlan.withPath({ Path: "c:\\tools;C:\\bin" }, { first: ["C:\\Tools"], last: [] })
    expect(env.Path).toBe("c:\\tools;C:\\bin")
  })

  test("ничего нашего не нужно — окружение как было", () => {
    const env = { Path: "C:\\bin" }
    expect(
      WindowsToolsPlan.withPath(
        env,
        WindowsToolsPlan.pathEntries({ gitbash: "g", python: "p", python3: "p3", jq: "j", zip: "z" }, OURS),
      ),
    ).toEqual(env)
  })

  test("Python человека без настоящего python3 — каталог с python3 в начало", () => {
    expect(WindowsToolsPlan.pathEntries({ python: "C:\\Py\\python.exe" }, {}, "D:\\shims").first).toEqual(["D:\\shims"])
    expect(
      WindowsToolsPlan.pathEntries({ python: "C:\\Py\\python.exe", python3: "C:\\Py\\python3.exe" }, {}, "D:\\shims")
        .first,
    ).toEqual([])
  })
})

test("модели называется только то, что правда есть", () => {
  expect(WindowsToolsPlan.available({}, {})).toEqual({
    bash: false,
    git: false,
    python: false,
    jq: false,
    zip: false,
    unzip: false,
  })
  expect(WindowsToolsPlan.available({}, OURS)).toEqual({
    bash: true,
    git: true,
    python: true,
    jq: true,
    zip: true,
    unzip: true,
  })
  expect(WindowsToolsPlan.available({ gitbash: "g" }, { python: OURS.python })).toEqual({
    bash: true,
    git: true,
    python: true,
    jq: false,
    zip: false,
    unzip: true,
  })
})

describe("Python в UTF-8", () => {
  test("вывод команд читается как UTF-8 — Python пишет в UTF-8", () => {
    expect(WindowsToolsPlan.withUtf8Python({ Path: "C:\\bin" }, {}, OURS)).toEqual({ Path: "C:\\bin", PYTHONUTF8: "1" })
    expect(WindowsToolsPlan.withUtf8Python({}, { python: "C:\\Py\\python.exe" }, {})).toEqual({ PYTHONUTF8: "1" })
  })

  test("заданное человеком не трогаем; без Python — не нужно", () => {
    expect(WindowsToolsPlan.withUtf8Python({ PythonUtf8: "0" }, {}, OURS)).toEqual({ PythonUtf8: "0" })
    expect(WindowsToolsPlan.withUtf8Python({}, {}, {})).toEqual({})
  })
})
