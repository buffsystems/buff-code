import { existsSync } from "node:fs"
import { cp, rename, rm } from "node:fs/promises"
import path from "node:path"

/**
 * Каталог сборки едет в ресурсах рядом с консолью, а служба запускается из копии консоли в профиле
 * (`userData/cli/<версия>`). Ядро ищет такие каталоги рядом со своим исполняемым файлом — значит,
 * каталог должен лечь и туда, в том числе к разложенной раньше версии. Копия собирается во
 * временном каталоге и встаёт на место одним переименованием: прерванная раскладка не оставляет
 * половину каталога.
 */
export async function stageDirectory(cli: string, directory: string, name: string): Promise<void> {
  const source = path.join(path.dirname(cli), name)
  const destination = path.join(directory, name)
  if (!existsSync(source) || existsSync(destination)) return
  const temp = `${destination}.${process.pid}.tmp`
  try {
    await cp(source, temp, { recursive: true, preserveTimestamps: true })
    await rename(temp, destination)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
