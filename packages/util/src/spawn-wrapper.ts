// Buff (#1053): the host of the engine may name a wrapper every started program goes through
// (BUFF_SPAWN_WRAPPER — an absolute path). A cloud machine names its jail: a program the agent,
// the person or a project's settings can choose — a shell command, the terminal, an MCP server,
// a hook, git with a repository's own hooks — then runs without the engine's private files
// (the service password, phone pairs, the chat database) and without its processes.
// Without the variable (a person's own computer) nothing changes.

export interface Wrapped {
  readonly command: string
  readonly args: string[]
}

/** The command as it is to be started: through the host's wrapper when one is named. */
export function wrapSpawn(
  command: string,
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
): Wrapped {
  const wrapper = env.BUFF_SPAWN_WRAPPER
  if (!wrapper) return { command, args: [...args] }
  return { command: wrapper, args: [command, ...args] }
}

/**
 * A command line meant for a shell (`shell: true` or a shell's path): the wrapper starts the shell
 * itself, so the whole line runs inside it — not only its first word. `undefined` — no wrapper.
 */
export function wrapShellLine(
  line: string,
  shell: string | boolean | undefined,
  env: Record<string, string | undefined> = process.env,
): Wrapped | undefined {
  const wrapper = env.BUFF_SPAWN_WRAPPER
  if (!wrapper || !shell) return undefined
  return { command: wrapper, args: [typeof shell === "string" ? shell : "/bin/sh", "-c", line] }
}
