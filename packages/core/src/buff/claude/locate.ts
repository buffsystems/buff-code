// Buff (#1174): где у человека Claude Code. Ставят его по-разному — своим установщиком, через npm,
// Homebrew, bun, volta, — а у программы, запущенной системой, а не из терминала (служба, окно),
// PATH часто без этих папок: на macOS и Linux он берётся не из оболочки. Поэтому сначала PATH —
// это выбор самого человека, — потом места, куда Claude Code ставят обычно. Нестандартное место
// называет `BUFF_CLAUDE_BIN`: тогда смотрят только туда.
export * as ClaudeLocate from "./locate.js"

import path from "node:path"

export interface Input {
  readonly platform: NodeJS.Platform
  readonly env: Record<string, string | undefined>
  readonly home: string
  readonly exists: (file: string) => boolean
  /** Поиск по PATH (с расширениями Windows): путь или ничего. */
  readonly which: (name: string) => string | null | undefined
}

/** Места обычной установки, от более вероятного; пути — по правилам названной системы. */
export function places(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string[] {
  const config = env.CLAUDE_CONFIG_DIR?.trim()
  if (platform === "win32") {
    const p = path.win32
    return [
      // Свой установщик Claude Code.
      p.join(home, ".local", "bin", "claude.exe"),
      p.join(config || p.join(home, ".claude"), "local", "claude.exe"),
      // npm ставит обёртку .cmd; bun и volta — рядом со своими программами.
      ...(env.APPDATA ? [p.join(env.APPDATA, "npm", "claude.cmd")] : []),
      p.join(home, ".bun", "bin", "claude.exe"),
      ...(env.LOCALAPPDATA ? [p.join(env.LOCALAPPDATA, "Volta", "bin", "claude.exe")] : []),
    ]
  }
  const p = path.posix
  return [
    p.join(home, ".local", "bin", "claude"),
    p.join(config || p.join(home, ".claude"), "local", "claude"),
    ...(platform === "darwin" ? ["/opt/homebrew/bin/claude"] : ["/home/linuxbrew/.linuxbrew/bin/claude"]),
    "/usr/local/bin/claude",
    p.join(home, ".npm-global", "bin", "claude"),
    p.join(home, ".bun", "bin", "claude"),
    p.join(home, ".volta", "bin", "claude"),
    "/usr/bin/claude",
  ]
}

/** Путь к `claude`; `undefined` — Claude Code не установлен. */
export function locate(input: Input): string | undefined {
  const named = input.env.BUFF_CLAUDE_BIN?.trim()
  if (named) return input.exists(named) ? named : undefined
  return input.which("claude") || places(input.platform, input.env, input.home).find(input.exists)
}
