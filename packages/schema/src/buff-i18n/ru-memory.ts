import type { Catalog } from "../buff-i18n.js"

/** Память в окне и консоли (#1137): /memory, /pause-memory и строка хода о памяти. */
export const memory: Catalog = {
  "Memory paused for this chat — this conversation will not write or read new memories, and previously-loaded memory content should not be referenced.":
    "Память в этом чате приостановлена: в этом разговоре новые заметки не сохраняются и не читаются, а загруженное из памяти раньше не используется.",
  "Memory resumed — memory content may be referenced and new memories can be saved.":
    "Память снова работает: модель может опираться на неё и сохранять новые заметки.",
  "This chat cannot turn memory back on; resume it in the chat that started this one, or start a new chat.":
    "Этот чат не может снова включить память: верните её в чате, который запустил этот, или начните новый чат.",
  "imported from {file}": "подключён из {file}",
  "rule for {paths}": "правило для {paths}",
  "rule for every chat": "правило для каждого чата",
  "Waiting for your decision — the model does not read them yet.": "Ждут вашего решения — модель их пока не читает.",
  "Allowed: the model reads them.": "Разрешены: модель их читает.",
  "Not allowed: the model does not read them.": "Не разрешены: модель их не читает.",
  "Open the memory folder": "Открыть папку памяти",
  "The folder's path is copied": "Путь к папке скопирован",
  "Files from outside the project": "Файлы из-за пределов проекта",
  "The project's instructions import these files from outside it.":
    "Инструкции проекта подключают эти файлы из-за его пределов.",
  Allow: "Разрешить",
  Warnings: "Предупреждения",
  "The memory folder: {path}": "Папка памяти: {path}",
  "memory index — the model saves memories next to it": "оглавление памяти — рядом с ним модель сохраняет заметки",
  "Memory: files and the switch": "Память: файлы и выключатель",
  "Memory and instruction files, the memory folder and the switch for all memory":
    "Файлы памяти и инструкций, папка памяти и выключатель всей памяти",
  "Pause or resume memory in this chat": "Приостановить или вернуть память в этом чате",
  "The project's instructions import these files from outside it. Allow the model to read them?":
    "Инструкции проекта подключают эти файлы из-за его пределов. Разрешить модели их читать?",
  "Saved {n} memory|Saved {n} memories": "Сохранена {n} заметка|Сохранены {n} заметки|Сохранено {n} заметок",
  "Recalled {n} memory|Recalled {n} memories": "Вспомнена {n} заметка|Вспомнены {n} заметки|Вспомнено {n} заметок",
  "The project's instructions import files from outside it:": "Инструкции проекта подключают файлы из-за его пределов:",
  "Open in the editor": "Открыть в редакторе",
  "Set $EDITOR to edit files here. The file: {file}": "Чтобы править файлы здесь, задайте $EDITOR. Файл: {file}",
  "Open a chat to pause memory in it": "Откройте чат, чтобы приостановить в нём память",
}
