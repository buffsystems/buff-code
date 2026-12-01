// Текст ответа в подсказках и отрывках (#470): без разметки Markdown — «**Чайная лавка**» читается как «Чайная лавка».
import { expect, test } from "bun:test"
import { BuffPlainText } from "../src/buff-plain-text.js"
import { BuffSearch } from "../src/buff-search.js"
import { BuffQueryMap } from "../src/buff-query-map.js"

test("выделение, код, заголовки, списки, цитаты и ссылки — простым текстом", () => {
  expect(BuffPlainText.of("**Чайная лавка** — магазин")).toBe("Чайная лавка — магазин")
  expect(BuffPlainText.of("## Состав\n- `src/cart.js` — корзина\n1. шаг")).toBe("Состав\nsrc/cart.js — корзина\nшаг")
  expect(BuffPlainText.of("> цитата [кабинет](https://buff.systems) ![схема](a.png)")).toBe("цитата кабинет схема")
  expect(BuffPlainText.of("```js\nconst a = 1\n```")).toBe("const a = 1")
})

test("таблица — её ячейки через « · », без черт и строки-разделителя", () => {
  expect(BuffPlainText.of("| Вид | Цена |\n|---|---:|\n| пуэр | 980 |")).toBe("Вид · Цена\nпуэр · 980")
})

test("имена с подчёркиванием и одиночные звёздочки в формулах не ломаются", () => {
  expect(BuffPlainText.of("snake_case_name и 2 * 3 * 4")).toBe("snake_case_name и 2 * 3 * 4")
  expect(BuffPlainText.of("ls | grep cart")).toBe("ls | grep cart")
})

test("отрывок поиска и подсказка карты — без разметки", () => {
  expect(BuffSearch.fragment("Два чая: **Те Гуань Инь** — 760 ₽", "гуань", 40)).toEqual({
    before: "Два чая: Те ",
    match: "Гуань",
    after: " Инь — 760 ₽",
  })
  const preview = BuffQueryMap.preview({
    index: 1,
    text: "Что это?",
    answer: "**Чайная лавка** — магазин",
    running: false,
  } as never)
  expect(preview.answer).toBe("Чайная лавка — магазин")
})

// #1032: отрывок поиска читается простым текстом — по случаю на каждый вид разметки.
const CASES: [name: string, markdown: string, plain: string][] = [
  ["table row", "| Какао с маршмеллоу | 250 мл | 250 ₽ |", "Какао с маршмеллоу · 250 мл · 250 ₽"],
  ["table with an empty cell", "| | с корицей | 300 мл |\n|---|---|---|\n| | Какао | |", "с корицей · 300 мл\nКакао"],
  [
    "fenced code",
    "Блок подключается:\n```html\n<menu-block></menu-block>\n```",
    "Блок подключается:\n<menu-block></menu-block>",
  ],
  ["a fence left open", "одной строкой:\n```ht", "одной строкой:"],
  ["tilde fence", "~~~\nmake menu\n~~~", "make menu"],
  ["inline code", "запусти `npm run menu` и ``make``", "запусти npm run menu и make"],
  ["a code span keeps its marks", "файл `__init__.py` и `*.md`", "файл __init__.py и *.md"],
  ["a backtick with no pair", "меню в `src/me", "меню в src/me"],
  ["bold and italic", "**меню** *дня* и __новое__ _меню_", "меню дня и новое меню"],
  ["strikethrough", "~~старое~~ меню", "старое меню"],
  ["heading", "### Меню на осень", "Меню на осень"],
  ["list", "- суп\n* салат\n1. меню\n2) чай\n- [x] десерт", "суп\nсалат\nменю\nчай\nдесерт"],
  ["quote", "> меню утверждено", "меню утверждено"],
  ["rule", "до\n\n---\n\nпосле", "до\n\n\nпосле"],
  ["link", "смотри [меню кафе](https://example.org/menu) и ![фото](a.png)", "смотри меню кафе и фото"],
  ["inline formula", "цена \\(p = c \\cdot 1.2\\) и $x^2$", "цена p = c \\cdot 1.2 и x^2"],
  ["display formula", "\\[\nS = \\pi r^2\n\\]\n$$E = mc^2$$", "S = \\pi r^2\n\nE = mc^2"],
  ["money is not a formula", "от $5 до $6 и 310 $", "от $5 до $6 и 310 $"],
  [
    "names and arithmetic stay",
    "snake_case_name, 2 * 3 * 4, a_b и ls | grep",
    "snake_case_name, 2 * 3 * 4, a_b и ls | grep",
  ],
]
for (const [name, markdown, plain] of CASES)
  test(`plain text: ${name}`, () => {
    expect(BuffPlainText.of(markdown)).toBe(plain)
  })

test("the match stands right after a removed mark, and is the highlighted part", () => {
  expect(BuffSearch.fragment("| **меню** | 250 ₽ |", "меню", 40)).toEqual({
    before: "",
    match: "меню",
    after: " · 250 ₽",
  })
  expect(BuffSearch.fragment("см. [меню](https://x.y/z) и `меню.md`", "меню", 40)).toEqual({
    before: "см. ",
    match: "меню",
    after: " и меню.md",
  })
  expect(BuffSearch.fragment("### _Меню_\n```\nmenu\n```", "меню", 40)).toEqual({
    before: "",
    match: "Меню",
    after: " menu",
  })
  expect(BuffSearch.fragment("цена \\(меню\\)", "меню", 40)).toEqual({ before: "цена ", match: "меню", after: "" })
})
