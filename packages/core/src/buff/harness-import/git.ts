// Buff (#1138): что git проекта знает о его файлах — что игнорируется и какие файлы есть. Вне
// репозитория (или без git) — ничего не игнорируется и списка нет: тогда смотрят по диску.
import { execFile } from "node:child_process"

const LIMIT = 256 * 1024 * 1024

function git(root: string, args: string[], input?: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = execFile("git", ["-C", root, ...args], { maxBuffer: LIMIT }, (error, stdout) =>
      // check-ignore отвечает 1, когда игнорируемого нет; это не ошибка.
      resolve(error && error.code !== 1 ? undefined : stdout),
    )
    child.stdin?.on("error", () => undefined)
    child.stdin?.end(input ?? "")
  })
}

const list = (out: string | undefined): string[] => (out ?? "").split("\0").filter(Boolean)

/** Какие из путей (относительно `root`) git проекта игнорирует. */
export async function ignored(root: string, paths: readonly string[]): Promise<ReadonlySet<string>> {
  if (!paths.length) return new Set()
  return new Set(list(await git(root, ["check-ignore", "-z", "--stdin"], paths.join("\0") + "\0")))
}

/**
 * Файлы под `root`, относительными путями: в репозитории и новые, а игнорируемые — тоже (личные
 * файлы инструкций обычно игнорируются), игнорируемая папка — одной строкой. Вне репозитория — нет.
 */
export async function files(root: string): Promise<string[] | undefined> {
  const known = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
  if (known === undefined) return undefined
  const hidden = await git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"])
  return [...new Set([...list(known), ...list(hidden)])]
}
