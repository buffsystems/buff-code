// Имя продукта в интерфейсе десктопа — Buff Code (#398): переводы приходят от апстрима, и в
// каждом из ~50 языков десятки строк с «OpenCode». Подставляем при загрузке словаря.
import { expect, test } from "bun:test"
import { dict as appEn } from "@/runtime/i18n/en"
import { dict as appRu } from "@/runtime/i18n/ru"
import { dict as uiEn } from "@opencode/ui/i18n/en"
import { dict as uiRu } from "@opencode/ui/i18n/ru"
import { brandDictionary } from "./brand"
import { RU_UPSTREAM, RU_UPSTREAM_FIXES } from "./i18n/ru-upstream"

test("the product is named Buff Code in every string", () => {
  const dict = brandDictionary({
    "provider.connect.oauth.code.visit.suffix": " and enter the code below to use {{provider}} models in OpenCode.",
    "app.name.desktop": "OpenCode Desktop",
    "toast.update.description": "A new version of OpenCode ({{version}}) is now available to install.",
    "server.connect.scan.invalid": "This is not an OpenCode pairing code. Scan the code shown by opencode pair.",
    "settings.general.row.theme.description": "Настройте, как выглядит OpenCode.",
  })
  expect(dict["provider.connect.oauth.code.visit.suffix"]).toBe(
    " and enter the code below to use {{provider}} models in Buff Code.",
  )
  expect(dict["app.name.desktop"]).toBe("Buff Code")
  expect(dict["toast.update.description"]).toContain("Buff Code ({{version}})")
  expect(dict["server.connect.scan.invalid"]).toBe(
    "This is not a Buff Code pairing code. Scan the code shown by buff pair.",
  )
  expect(dict["settings.general.row.theme.description"]).toBe("Настройте, как выглядит Buff Code.")
})

test("the trademark notice stays as it is — it is about OpenCode, not about us", () => {
  const notice = "OpenCode is a registered trademark of Anomaly Innovations, Inc."
  expect(brandDictionary({ "settings.about.trademark": notice })["settings.about.trademark"]).toBe(notice)
})

test("a dictionary with a missing value does not break the window (#469)", () => {
  const dict = brandDictionary({ "app.name.desktop": "OpenCode Desktop", "some.key": undefined } as unknown as Record<
    string,
    string
  >)
  expect(dict["app.name.desktop"]).toBe("Buff Code")
  expect(dict["some.key"]).toBeUndefined()
})

// #1176: OpenCode Zen, OpenCode Go и OpenCode Console — сторонние сервисы апстрима, у них свои имена.
test("upstream's own services keep their names", () => {
  const dict = brandDictionary({
    "provider.connect.opencodeZen.line1":
      "OpenCode Zen gives you access to a curated set of reliable optimized models for coding agents.",
    "dialog.usageExceeded.freeTier.description":
      "Subscribe to OpenCode Go for reliable access to the best open-source models, starting at $5/month.",
    "some.console": "Sign in with your OpenCode Console account to use it in OpenCode.",
    "dialog.model.unpaid.freeModels.title": "Free models provided by OpenCode",
    "sidebar.gettingStarted.line1": "OpenCode includes free models so you can start immediately.",
  })
  expect(dict["provider.connect.opencodeZen.line1"]).toBe(
    "OpenCode Zen gives you access to a curated set of reliable optimized models for coding agents.",
  )
  expect(dict["dialog.usageExceeded.freeTier.description"]).toBe(
    "Subscribe to OpenCode Go for reliable access to the best open-source models, starting at $5/month.",
  )
  expect(dict["some.console"]).toBe("Sign in with your OpenCode Console account to use it in Buff Code.")
  expect(dict["dialog.model.unpaid.freeModels.title"]).toBe("Free models provided by OpenCode Zen")
  expect(dict["sidebar.gettingStarted.line1"]).toBe("OpenCode Zen includes free models so you can start immediately.")
})

test("upstream's services keep their names in Russian too", () => {
  const dict = brandDictionary({
    "provider.connect.opencodeZen.line1":
      "OpenCode Zen даёт вам доступ к отобранным надёжным оптимизированным моделям для агентов программирования.",
    "dialog.usageExceeded.freeTier.description":
      "Подпишитесь на OpenCode Go для надёжного доступа к лучшим моделям с открытым исходным кодом, от $5/месяц.",
    "dialog.model.unpaid.freeModels.title": "Бесплатные модели от OpenCode",
    "dialog.server.description": "Выберите сервер OpenCode, к которому подключается приложение.",
  })
  expect(dict["provider.connect.opencodeZen.line1"]).toStartWith("OpenCode Zen даёт")
  expect(dict["dialog.usageExceeded.freeTier.description"]).toStartWith("Подпишитесь на OpenCode Go для")
  expect(dict["dialog.model.unpaid.freeModels.title"]).toBe("Бесплатные модели от OpenCode Zen")
  expect(dict["dialog.server.description"]).toBe("Выберите сервер Buff Code, к которому подключается приложение.")
})

test("the window's real dictionaries name upstream's services correctly (en, ru)", () => {
  const en: Record<string, string> = brandDictionary({ ...appEn, ...uiEn })
  const ru: Record<string, string> = brandDictionary({ ...appRu, ...uiRu, ...RU_UPSTREAM, ...RU_UPSTREAM_FIXES })
  expect(en["provider.connect.opencodeZen.line1"]).toStartWith("OpenCode Zen gives you access")
  expect(en["dialog.model.unpaid.freeModels.title"]).toBe("Free models provided by OpenCode Zen")
  expect(en["dialog.usageExceeded.freeTier.description"]).toStartWith("Subscribe to OpenCode Go for")
  expect(ru["provider.connect.opencodeZen.line1"]).toStartWith("OpenCode Zen даёт")
  expect(ru["dialog.model.unpaid.freeModels.title"]).toBe("Бесплатные модели от OpenCode Zen")
  expect(ru["dialog.usageExceeded.freeTier.description"]).toStartWith("Подпишитесь на OpenCode Go для")
  for (const dict of [en, ru]) {
    const wrong = Object.entries(dict).filter(([, text]) => /Buff Code (Zen|Go|Console)\b/.test(text))
    expect(wrong).toEqual([])
    // Просто «OpenCode» остаётся только там, где речь не о нас: товарный знак и сервис апстрима.
    const upstream = Object.keys(dict).filter((key) => /OpenCode(?! (Zen|Go|Console)\b)/.test(dict[key]!))
    expect(upstream).toEqual(["settings.about.trademark"])
  }
})

// #1176: скрипт запуска рабочего дерева получает переменные под именем Buff.
test("worktree startup hints name Buff's variables (en, ru)", () => {
  const en: Record<string, string> = brandDictionary({ ...appEn, ...uiEn })
  const ru: Record<string, string> = brandDictionary({ ...appRu, ...uiRu, ...RU_UPSTREAM, ...RU_UPSTREAM_FIXES })
  expect(en["project.settings.worktree.startup.hint.base"]).toBe("Use $BUFF_WORKTREE_BASE for the base worktree.")
  expect(en["project.settings.worktree.startup.hint.new"]).toBe("Use $BUFF_WORKTREE_PATH for the new worktree.")
  expect(en["dialog.project.edit.worktree.startup.description"]).toBe(
    "Runs after creating a new worktree. Use $BUFF_WORKTREE_BASE for the base worktree and $BUFF_WORKTREE_PATH for the new worktree.",
  )
  expect(ru["project.settings.worktree.startup.hint.base"]).toBe("$BUFF_WORKTREE_BASE — исходное рабочее дерево.")
  expect(ru["project.settings.worktree.startup.hint.new"]).toBe("$BUFF_WORKTREE_PATH — новое рабочее дерево.")
  for (const dict of [en, ru]) expect(Object.keys(dict).filter((key) => /OPENCODE_/.test(dict[key]!))).toEqual([])
})
