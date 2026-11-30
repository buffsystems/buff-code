import type { Archive } from "../../../src/buff/chat-import/model"

/** Архив из файлов в памяти: строки — JSON или текст, байты — как есть. */
export function fakeArchive(files: Record<string, string | Uint8Array | unknown>): Archive {
  const body = (name: string) => {
    if (!(name in files)) throw new Error(`no ${name}`)
    const v = files[name]
    return typeof v === "string" || v instanceof Uint8Array ? v : JSON.stringify(v)
  }
  return {
    names: () => Object.keys(files),
    text: async (name) => {
      const v = body(name)
      return typeof v === "string" ? v : new TextDecoder().decode(v)
    },
    bytes: async (name) => {
      const v = body(name)
      return typeof v === "string" ? new TextEncoder().encode(v) : v
    },
  }
}
