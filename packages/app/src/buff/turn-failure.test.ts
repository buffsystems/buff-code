// Ошибка хода словами, по которым понятно, что делать (#458). Правила — общие для окна и
// консоли (`@opencode/schema/buff-turn-failure`).
import { expect, test } from "bun:test"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { EMPTY_ANSWER, fileFollowUp, isEmptyAnswer, isSizeRefusal, readsFormats, turnFailure } from "@opencode/schema/buff-turn-failure"

const ru: BuffI18n.T = (text, params) => BuffI18n.t("ru", text, params)
const en: BuffI18n.T = (text, params) => BuffI18n.t("en", text, params)

const buff = (error: { type: string; message: string; status?: number }) => turnFailure(error, "buff", ru)

test("a request with no organisation says to choose the context", () => {
  expect(buff({ type: "provider.auth", message: "not a member of ", status: 403 })).toMatchObject({
    text: "Для этого каталога не выбраны организация и проект Buff. Выберите контекст и повторите.",
    action: "choose-context",
  })
})

test("an organisation one is not a member of is named", () => {
  expect(buff({ type: "provider.auth", message: "not a member of acme", status: 403 })).toMatchObject({
    text: "У вас нет доступа к организации acme. Выберите другую организацию или обратитесь к администратору.",
    action: "choose-context",
  })
})

test("a sign-in that no longer holds offers to sign in again", () => {
  expect(buff({ type: "provider.auth", message: "Устройство отозвано — войдите заново", status: 401 })).toMatchObject({
    text: "Вход в Buff больше не действует: Устройство отозвано — войдите заново",
    action: "sign-in",
  })
})

// #455: бэкенд отказывает кодом 402, когда баланс организации исчерпан.
test("an organisation out of funds says so and offers the cabinet", () => {
  const out = { type: "provider.quota", message: "Недостаточно средств: пополните баланс организации", status: 402 }
  expect(buff(out)).toMatchObject({
    text: "Средства организации закончились. Пополните баланс в кабинете Buff и повторите.",
    action: "top-up",
  })
  expect(turnFailure(out, "openai").action).toBeUndefined()
})

test("a lost connection says what to check", () => {
  expect(buff({ type: "provider.transport", message: "fetch failed" })).toMatchObject({
    text: "Нет связи с коннектором компании. Проверьте сеть и повторите.",
  })
  expect(buff({ type: "provider.transport", message: "fetch failed" }).action).toBeUndefined()
})

test("an error with nothing to read still says something", () => {
  expect(buff({ type: "unknown", message: "" }).text).toBe("Модель не ответила. Повторите запрос.")
  expect(turnFailure({ type: "unknown", message: "" }, "buff").text).toBe("The model did not answer. Repeat the request.")
})

test("any other error reads as it came", () => {
  expect(buff({ type: "provider.internal", message: "upstream timeout", status: 502 }).text).toBe("upstream timeout")
})

// #562: у своего провайдера сразу видно, чья проблема — провайдера, Buff Code или входа в Buff.
const own = (error: { type: string; message: string; status?: number }) =>
  turnFailure(error, "openrouter", ru, "OpenRouter")

test("a key the provider rejects is the provider key, not Buff", () => {
  expect(own({ type: "provider.auth", message: "User not found.", status: 401 })).toMatchObject({
    text:
      "OpenRouter отклонил ключ (ответ 401: User not found). Дело в ключе провайдера, а не в Buff Code и не во входе в Buff Systems. " +
      "Проверьте, что ключ для запросов к моделям (у OpenRouter — API Key, не Management Key), и замените его.",
    action: "replace-key",
  })
  // Слова Buff у чужого провайдера не толкуются.
  expect(own({ type: "provider.auth", message: "not a member of ", status: 403 }).action).toBe("replace-key")
})

test("a proxy that answers 401 for its own network or database failure is not blamed on the key (#886)", () => {
  // LiteLLM answers 401 when its auth check cannot reach its database or the upstream.
  for (const message of [
    "Authentication Error - All connection attempts failed",
    "Authentication Error - remaining connection slots are reserved for non-replication superuser connections",
  ]) {
    const got = turnFailure({ type: "provider.auth", message, status: 401 }, "litellm", ru, "LiteLLM")
    expect(got.action).toBeUndefined()
    expect(got.text).toStartWith("Сбой на стороне LiteLLM")
    expect(got.text).not.toContain("ключ")
  }
})

test("the provider id stands in for a missing name", () => {
  expect(turnFailure({ type: "provider.auth", message: "bad key", status: 401 }, "litellm", ru).text).toStartWith(
    "litellm отклонил ключ (ответ 401: bad key).",
  )
})

test("each provider failure names the provider and what to do", () => {
  expect(own({ type: "provider.quota", message: "Insufficient credits", status: 402 }).text).toBe(
    "У вашего аккаунта OpenRouter закончились средства или квота (ответ 402: Insufficient credits). Пополните его у провайдера или выберите другую модель.",
  )
  expect(own({ type: "provider.rate-limit", message: "Too many requests", status: 429 }).text).toBe(
    "OpenRouter ограничил частоту запросов (ответ 429: Too many requests). Подождите и повторите.",
  )
  expect(own({ type: "provider.invalid-request", message: "No such model", status: 404 }).text).toBe(
    "OpenRouter не знает эту модель (ответ 404: No such model). Выберите другую модель.",
  )
  expect(own({ type: "provider.transport", message: "fetch failed" }).text).toBe(
    "OpenRouter недоступен: не удаётся подключиться к его адресу. Проверьте, что сервер провайдера запущен и адрес указан верно, затем повторите.",
  )
  expect(own({ type: "provider.internal", message: "upstream error", status: 502 }).text).toBe(
    "Сбой на стороне OpenRouter (ответ 502: upstream error). Повторите позже.",
  )
  expect(own({ type: "provider.content-filter", message: "flagged" }).text).toBe(
    "OpenRouter отклонил запрос своим фильтром содержимого (flagged).",
  )
  expect(own({ type: "provider.invalid-request", message: "max_tokens too large", status: 400 }).text).toBe(
    "OpenRouter отклонил запрос (ответ 400: max_tokens too large).",
  )
})

test("a model Buff Code cannot reach offers to connect the provider", () => {
  expect(own({ type: "provider.no-route", message: "Model unavailable: openrouter/x" })).toMatchObject({
    text: "Buff Code не может обратиться к модели OpenRouter (Model unavailable: openrouter/x). Подключите провайдера или выберите другую модель.",
    action: "connect-provider",
  })
})

test("a failure that is not the provider's is Buff Code's", () => {
  expect(own({ type: "unknown", message: "boom" }).text).toBe(
    "Ошибка в Buff Code (boom). Скопируйте подробности и передайте в поддержку.",
  )
  expect(own({ type: "unknown", message: "" }).text).toBe("Модель не ответила. Повторите запрос.")
})

test("the details carry everything support would ask for", () => {
  expect(buff({ type: "provider.auth", message: "not a member of acme", status: 403 }).details).toBe(
    "Тип: provider.auth\nКод ответа: 403\nСообщение: not a member of acme",
  )
  expect(buff({ type: "unknown", message: "boom" }).details).toBe("Тип: unknown\nСообщение: boom")
})

test("a finished step with nothing in it is an empty answer", () => {
  const step = { content: [], finish: "stop", time: { created: 1, completed: 2 } }
  expect(isEmptyAnswer(step)).toBe(true)
  expect(buff(EMPTY_ANSWER).text).toBe("Модель не ответила. Повторите запрос.")
})

test("a step with content, an error, tool calls or still running is not an empty answer", () => {
  const step = { content: [], finish: "stop", time: { created: 1, completed: 2 } }
  expect(isEmptyAnswer({ ...step, content: [{ type: "text" }] })).toBe(false)
  expect(isEmptyAnswer({ ...step, error: { type: "unknown", message: "boom" } })).toBe(false)
  expect(isEmptyAnswer({ ...step, finish: "tool-calls" })).toBe(false)
  expect(isEmptyAnswer({ ...step, finish: undefined, time: { created: 1 } })).toBe(false)
})

test("a turn that failed before the model answered points at the usual cause", () => {
  expect(buff({ type: "turn-failed", message: "" })).toMatchObject({
    text: "Запрос не дошёл до модели: она недоступна в этом каталоге. Выберите контекст Buff и модель, затем повторите.",
    action: "choose-context",
  })
})

// #757: модель отвергла запрос с файлами — карточка называет файлы и предлагает, как быть.
test("a request with files the model rejected names the files", () => {
  const failure = turnFailure(
    {
      type: "provider.invalid-request",
      message: "Image input is not supported.",
      status: 400,
      attachments: [{ name: "logo.png", mime: "image/png" }, { mime: "application/pdf" }],
    },
    "litellm",
    ru,
    "LiteLLM",
  )
  expect(failure).toMatchObject({
    text: "Модель не приняла запрос с файлами logo.png, PDF (ответ 400: Image input is not supported). Возможно, она не читает такие файлы — выберите, как продолжить.",
    files: { names: ["logo.png", "PDF"], formats: ["image", "pdf"] },
  })
  expect(failure.action).toBeUndefined()
  expect(failure.details).toContain("Image input is not supported.")
})

test("files mean nothing for a failure they cannot cause", () => {
  expect(
    turnFailure({ type: "provider.rate-limit", message: "Slow down", status: 429 }, "litellm", ru, "LiteLLM").files,
  ).toBeUndefined()
})

test("the shortcuts send a prepared message that stops sending the format", () => {
  const files = { names: ["logo.png", "brand.pdf"], formats: ["image", "pdf"] as const }
  expect(fileFollowUp("analyze", files, ru)).toEqual({
    text: "Модель не может прочитать logo.png, brand.pdf напрямую. Разбери их кодом или инструментами командной строки: извлеки текст, цвета, структуру — всё, что нужно для задачи, — и продолжай задачу.",
    metadata: { omitMedia: ["image", "pdf"], omitAs: "code" },
  })
  expect(fileFollowUp("without-files", files, ru)).toEqual({
    text: "Продолжай задачу без файлов logo.png, brand.pdf.",
    metadata: { omitMedia: ["image", "pdf"], omitAs: "ignore" },
  })
})

test("a model reads the files when it takes every format of them", () => {
  expect(readsFormats(["text", "image", "pdf"], ["image", "pdf"])).toBe(true)
  expect(readsFormats(["text", "image"], ["image", "pdf"])).toBe(false)
  expect(readsFormats(["text"], [])).toBe(true)
})

test("the provider's words are quoted short: first line, without the wrappers of proxies", () => {
  const failure = turnFailure(
    {
      type: "provider.invalid-request",
      message:
        "litellm.BadRequestError: OpenAIException - litellm.BadRequestError: OpenAIException - Invalid request\n\nLiteLLM: model group 'glm' failed with the error above.",
      status: 400,
      attachments: [{ name: "brand.png", mime: "image/png" }],
    },
    "litellm",
    ru,
  )
  expect(failure.text).toBe(
    "Модель не приняла запрос с файлами brand.png (ответ 400: Invalid request). Возможно, она не читает такие файлы — выберите, как продолжить.",
  )
  expect(failure.details).toContain("LiteLLM: model group 'glm' failed")
})

// #929: the runtime's own words of a network failure tell a person nothing — they go to the details.
test("an unreachable provider says what to check, without the runtime's words", () => {
  const refused = {
    type: "provider.transport",
    message: "ConnectionRefused: Unable to connect. Is the computer able to access the url?",
  }
  const ru = own(refused)
  expect(ru.text).toBe(
    "OpenRouter недоступен: не удаётся подключиться к его адресу. Проверьте, что сервер провайдера запущен и адрес указан верно, затем повторите.",
  )
  expect(ru.details).toBe(
    "Тип: provider.transport\nСообщение: ConnectionRefused: Unable to connect. Is the computer able to access the url?",
  )
  expect(turnFailure(refused, "litellm", BuffI18n.english, "LiteLLM").text).toBe(
    "LiteLLM is unreachable: cannot connect to its address. Check that the provider's server is running and the address is right, then retry.",
  )
})

test("a proxy that answers 401 with Bun's ConnectionRefused is not blamed on the key (#929)", () => {
  const got = turnFailure(
    { type: "provider.auth", message: "Authentication Error - ConnectionRefused", status: 401 },
    "litellm",
    ru,
    "LiteLLM",
  )
  expect(got.action).toBeUndefined()
  expect(got.text).toStartWith("Сбой на стороне LiteLLM")
})

test("other failures quote the provider short: the first line, without proxy wrappers", () => {
  const long = "litellm.BadRequestError: OpenAIException - Bad input\nTraceback (most recent call last): …"
  expect(own({ type: "provider.invalid-request", message: long, status: 400 }).text).toBe(
    "OpenRouter отклонил запрос (ответ 400: Bad input).",
  )
  expect(own({ type: "unknown", message: "x".repeat(400) }).text).toBe(
    `Ошибка в Buff Code (${"x".repeat(159)}…). Скопируйте подробности и передайте в поддержку.`,
  )
  expect(buff({ type: "provider.auth", message: "Device revoked\nstack…", status: 401 }).text).toBe(
    "Вход в Buff больше не действует: Device revoked",
  )
  expect(buff({ type: "provider.internal", message: "upstream timeout\nat line 1", status: 502 }).text).toBe(
    "upstream timeout",
  )
})

// #966: подписка личного аккаунта Buff. Отказы сервер уже говорит словами для человека —
// они показываются как есть, без «ответ 402:» и без совета «подключите провайдера».
const account = (error: { type: string; message: string; status?: number }) => turnFailure(error, "buff-account", ru)

test("the Buff account's refusals are shown in the server's own words", () => {
  for (const [status, type, message] of [
    [402, "provider.quota", "Нет действующей подписки — модели недоступны."],
    [403, "provider.auth", "Доступ к чату остановлен. Напишите в поддержку."],
    [422, "provider.invalid-request", "Лимит подписки исчерпан. Сколько использовано и когда лимит обновится — в разделе «Расход»."],
    [429, "provider.rate-limit", "Превышен лимит запросов к модели по вашему тарифу. Повторите через 12 с."],
    [413, "provider.invalid-request", "Запрос к модели слишком большой (максимум 1 МБ). Сократите контекст или уберите часть вложений."],
    [200, "provider.unknown", "Модель не смогла ответить. Повторите запрос."],
  ] as const)
    expect(account({ type, message, status }).text).toBe(message)
})

// #962, #1014: в облачной машине модели идут через брокер Buff — для движка это «свой» провайдер
// (`gw`). Исчерпанный лимит подписки он говорит кодом 422 и словами для человека: они показываются
// как есть — без «gw отклонил запрос», без «ответ 422:» и без совета пополнить счёт у провайдера.
test("a 422 budget refusal is shown in the broker's own words, whatever the provider", () => {
  const said = "Лимит подписки исчерпан. Сколько использовано и когда лимит обновится — в разделе «Расход»."
  const refused = { type: "provider.quota", message: ` ${said}\n`, status: 422 }
  for (const provider of ["gw", "buff-account", "litellm", "buff"]) {
    const failure = turnFailure(refused, provider, ru, "LiteLLM")
    expect(failure.text).toBe(said)
    expect(failure.action).toBeUndefined()
    expect(failure.details).toBe(`Тип: provider.quota\nКод ответа: 422\nСообщение:  ${said}\n`)
  }
  const english = "The subscription limit is used up. See «Usage» for how much is used and when it resets."
  expect(turnFailure({ ...refused, message: english }, "gw", en, "gw").text).toBe(english)
})

test("only the 422 budget refusal is the broker's: other quota and other 422 refusals read as before", () => {
  expect(own({ type: "provider.quota", message: "Insufficient credits", status: 402 }).text).toBe(
    "У вашего аккаунта OpenRouter закончились средства или квота (ответ 402: Insufficient credits). Пополните его у провайдера или выберите другую модель.",
  )
  expect(own({ type: "provider.quota", message: "Insufficient credits" }).text).toStartWith(
    "У вашего аккаунта OpenRouter закончились средства или квота (Insufficient credits).",
  )
  expect(own({ type: "provider.invalid-request", message: "Unprocessable", status: 422 }).text).toBe(
    "OpenRouter отклонил запрос (ответ 422: Unprocessable).",
  )
  expect(buff({ type: "provider.quota", message: "Недостаточно средств", status: 402 }).action).toBe("top-up")
})

test("a lost connection to the Buff account's site says what to check", () => {
  expect(account({ type: "provider.transport", message: "ConnectionRefused: Unable to connect" }).text).toBe(
    "Нет связи с Buff. Проверьте подключение к интернету и повторите.",
  )
})

test("a Buff account failure without words still says something", () => {
  expect(account({ type: "provider.unknown", message: "" }).text).toBe("Модель не ответила. Повторите запрос.")
})

test("a Buff account request too large with a picture says the size, not «the model may not read such files»", () => {
  const message = "Запрос к модели слишком большой (максимум 1 МБ). Сократите контекст или уберите часть вложений."
  const failure = turnFailure(
    { type: "provider.invalid-request", message, status: 413, attachments: [{ mime: "image/png", name: "shot.png" }] },
    "buff-account",
    ru,
  )
  expect(failure.text).toBe(message)
  expect(failure.files).toBeUndefined()
})

// #1034: провайдер отверг запрос по размеру (413 или слова о размере при другом коде) — причина в
// размере запроса, а не в том, читает ли модель такие файлы. Карточки с файлами нет: «анализировать
// кодом» и «сменить модель» размер не уменьшают; что делать — сказано словами.
test("a request refused for its size is a plain failure that says what to do, without the files card", () => {
  const attachments = [
    { mime: "image/png", name: "source.png" },
    { mime: "image/png", name: "preview.png" },
  ]
  const said = turnFailure(
    { type: "provider.invalid-request", message: "Request body too large (limit 7864320 bytes)", status: 400, attachments },
    "buff",
    ru,
  )
  expect(said.text).toBe(
    "Запрос слишком большой для провайдера модели (ответ 400: Request body too large (limit 7864320 bytes)): с каждым запросом отправляется весь чат вместе с картинками и файлами. Начните новый чат или сожмите этот: «Сжать чат» (/compact).",
  )
  expect(said.files).toBeUndefined()
  expect(said.action).toBeUndefined()
  const english = turnFailure(
    { type: "provider.invalid-request", message: "Payload Too Large", status: 413 },
    "openrouter",
    BuffI18n.english,
    "OpenRouter",
  )
  expect(english.text).toBe(
    "The request is too large for the model provider (response 413: Payload Too Large): the whole chat, with its pictures and files, is sent with every request. Start a new chat or compact this one: «Compact chat» (/compact).",
  )
  expect(english.files).toBeUndefined()
})

test("a size refusal is told from a rate limit that speaks of a request too large", () => {
  expect(isSizeRefusal({ type: "provider.invalid-request", message: "Request body too large (limit 7864320 bytes)", status: 400 })).toBe(true)
  expect(isSizeRefusal({ type: "provider.invalid-request", message: "whatever", status: 413 })).toBe(true)
  expect(isSizeRefusal({ type: "provider.invalid-request", message: "image input is not supported", status: 400 })).toBe(false)
  expect(
    isSizeRefusal({ type: "provider.rate-limit", message: "Request too large for gpt-4o on tokens per min (TPM)", status: 429 }),
  ).toBe(false)
})

test("a refusal with files that is not about size still offers the three ways", () => {
  const failure = turnFailure(
    { type: "provider.invalid-request", message: "image input is not supported", status: 400, attachments: [{ mime: "image/png", name: "a.png" }] },
    "buff",
    ru,
  )
  expect(failure.text).toBe(
    "Модель не приняла запрос с файлами a.png (ответ 400: image input is not supported). Возможно, она не читает такие файлы — выберите, как продолжить.",
  )
})
