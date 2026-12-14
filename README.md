<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="buff/assets/logo-dark.svg">
    <img src="buff/assets/logo.svg" alt="Buff Development" width="420">
  </picture>
</p>

<p align="center">
  <b>Buff Code — среда разработки для инженеров, которые пишут код сами.</b><br>
  Консоль и приложение на моделях, знаниях и подключениях вашей организации — или на вашей собственной модели.
</p>

<p align="center">
  <a href="https://github.com/buffsystems/buff-code/releases"><img alt="Выпуск" src="https://img.shields.io/github/v/release/buffsystems/buff-code?label=%D0%B2%D1%8B%D0%BF%D1%83%D1%81%D0%BA&color=2563eb"></a>
  <a href="LICENSE"><img alt="Лицензия" src="https://img.shields.io/badge/лицензия-MIT-64748b"></a>
  <a href="https://buff.systems/docs/buff-code"><img alt="Документация" src="https://img.shields.io/badge/документация-buff.systems-0b0d12"></a>
</p>

<p align="center">
  <a href="#установка">Установка</a> ·
  <a href="#что-умеет">Что умеет</a> ·
  <a href="#как-это-работает">Как это работает</a> ·
  <a href="#сборка-из-исходников">Сборка</a> ·
  <a href="https://buff.systems/docs/buff-code">Документация</a> ·
  <a href="README.en.md">English</a>
</p>

---

**Buff Code** — агент в вашей папке проекта: консоль `buff` и приложение для Linux, macOS и Windows. Это второй способ работать с [Buff](https://buff.systems): в веб-приложении задачу ведёт платформа — сама пишет код, проверяет и приносит на приёмку; в Buff Code код пишет инженер, а модель помогает ему в его папке и терминале — с тем же знанием о компании.

К моделям Buff Code подключается через коннектор компании, через LiteLLM или напрямую — подходит любой OpenAI-совместимый эндпоинт. Через коннектор он получает и остальное, что есть у организации: знания, репозитории, подключения и запись каждого хода в кабинете.

<p align="center">
  <img src="buff/assets/shots/console.png" alt="Buff Code в терминале: модель открыла запись базы знаний и ответила по правилу команды" width="430">
  <img src="buff/assets/shots/window.png" alt="Приложение Buff Code: ответ агента в окне" width="430">
</p>

## Установка

Консоль — одной командой:

```sh
curl -fsSL https://github.com/buffsystems/buff-code/releases/latest/download/install | bash
```

Скрипт берёт консоль из [выпусков](https://github.com/buffsystems/buff-code/releases) этого репозитория и сверяет контрольную сумму; если GitHub недоступен — переходит на зеркало [buff.systems/downloads](https://buff.systems/downloads) (`BUFF_SOURCE=mirror` — сразу на зеркало).

На Windows приложение ставится одной командой. В PowerShell:

```powershell
curl.exe -fL -o "$env:TEMP\buff-code-setup.exe" https://github.com/buffsystems/buff-code/releases/latest/download/buff-code-desktop-win-x64.exe; & "$env:TEMP\buff-code-setup.exe"
```

В командной строке (cmd.exe):

```bat
curl.exe -fL -o "%TEMP%\buff-code-setup.exe" https://github.com/buffsystems/buff-code/releases/latest/download/buff-code-desktop-win-x64.exe && "%TEMP%\buff-code-setup.exe"
```

Консоль `buff` на Windows ставится той же командой, что выше, из Git Bash.

Приложение для Linux, macOS и Windows — там же, в выпусках. Список сумм `SHA256SUMS` подписан cosign, открытый ключ [`cosign.pub`](cosign.pub) лежит в репозитории: `cosign verify-blob --key cosign.pub --signature SHA256SUMS.sig SHA256SUMS`. При первом запуске Buff Code спросит адрес коннектора вашей компании и код из кабинета — или предложит подключить свою модель. Подробно — [Установка](https://buff.systems/docs/buff-code/install) и [Вход](https://buff.systems/docs/buff-code/sign-in).

## Что умеет

| | |
|---|---|
| **Знания компании под рукой** | Модель читает базу знаний организации и предлагает в неё записи, ищет по репозиториям проекта без клона на машине и вызывает инструменты подключений коннектора — трекеры, wiki, ваши серверы MCP. |
| **Видно и обратимо** | Под каждым ответом — что агент изменил; дифф, безопасный откат с проверкой чужих правок. Запросы разрешений с предпросмотром правки. |
| **Большие задачи — по плану** | План с утверждением, список дел агента и цель `/goal`: агент делает ходы, пока проверка не подтвердит результат. Сценарии — субагенты по фазам с проверками. |
| **По расписанию** | Автоматизации: задачи агенту по расписанию, их запускает служба на машине — и при закрытом окне. |
| **Сам себя настраивает** | Режим «Настройка»: попросите простыми словами подключить почту, папку, трекер или любой другой сервис — агент разберётся, как до него дотянуться, спросит нужное формой (пароли и ключи — в защищённое поле, он их не видит), подключит, проверит и расскажет, что теперь умеет. С разрешения улучшает свои подключения, навыки и инструкции. Работает и с телефона. |
| **Отвечает графиком** | Числа в ответе агент показывает интерактивным графиком прямо в чате: линии, столбцы, доли, воронки, потоки, диаграмма Ганта и другие — в окне, веб-клиенте и на телефоне, в консоли — таблицей. Свой вид визуализации попросите в самонастройке: агент сделает плагин чатов, проверит и покажет. |
| **С телефона** | Приложение Buff для Android и iPhone: разрешите команду, ответьте агенту и начните сессию с телефона — [Google Play](https://play.google.com/store/apps/details?id=systems.buff.app) и [RuStore](https://www.rustore.ru/catalog/app/systems.buff.app); сборки и установка — в [buff-mobile](https://github.com/buffsystems/buff-mobile), другие магазины и подключение — [buff.systems/mobile](https://buff.systems/mobile). |
| **Git в окне** | Что изменено, коммит с сообщением от агента, отправка, ветки и история. |
| **Расширяется** | Свои серверы MCP, навыки, команды, субагенты, память `AGENTS.md` и хуки — из настроек окна и консоли. |
| **Режимы ИИ** | Режим размышлений и окно контекста на сессию — в композере, в настройках как дефолты (`thinking`, `context`) или командами `/thinking` и `/context`; с моделью организации коннектор приносит её окно и уровень по умолчанию. Смена остаётся строкой в ленте. |
| **Любые модели** | Модели организации через коннектор, шлюз LiteLLM или провайдер напрямую — OpenRouter, Anthropic, OpenAI, Ollama, LM Studio и любой OpenAI-совместимый эндпоинт; можно сочетать. |
| **Каждый ход записан** | Сессии разработки видны в кабинете: разработчику — свои, владельцу — все; по записям можно задавать вопросы. |

## Как это работает

Три пути к моделям — их можно сочетать:

```
                ┌─▶ коннектор компании ──▶ Buff  (модели организации, знания, записи)
Buff Code ──────┼─▶ LiteLLM               (OpenAI-совместимый шлюз к моделям)
(машина         └─▶ провайдер напрямую    (OpenRouter, Anthropic, OpenAI, Ollama, LM Studio…)
 разработчика)
```

- **Через [коннектор](https://github.com/buffsystems/buff-connector) компании** (шлюз разработчика) — модели, которые выбрал администратор, база знаний, репозитории проекта и инструменты подключений, запись каждого хода в кабинете. Ключей провайдеров на машине разработчика нет; вход — по коду из кабинета.
- **Через LiteLLM** — шлюз к моделям по OpenAI-совместимому API: ключ шлюза вместо ключей провайдеров.
- **Напрямую** — к любому OpenAI-совместимому эндпоинту: облачный провайдер со своим ключом или локальная модель.

Buff Code — форк [opencode](https://github.com/anomalyco/opencode) (MIT): ядро держим близко к апстриму, своё строим на его точках расширения.

## Сборка из исходников

Нужен [Bun](https://bun.sh) 1.4.

```sh
bun install
bun dev ~/my-project  # консоль из исходников на каталоге проекта
```

`buff/Makefile` собирает артефакты выпуска (`make -C buff dist`, `make -C buff desktop`) в контейнере — инструменты одинаковы везде.

## Участие и лицензия

Ошибки и предложения — через [issues](https://github.com/buffsystems/buff-code/issues), правки — pull request'ом; правила — в [CONTRIBUTING.md](CONTRIBUTING.md) (включая работу с ИИ-помощниками). Репозиторий публикуется снимком на каждый выпуск Buff: принятые изменения выходят в следующем.

Лицензия — [MIT](LICENSE): © opencode, © Buff Systems. Дизайн-система — [buff-ui](https://github.com/buffsystems/buff-ui).
