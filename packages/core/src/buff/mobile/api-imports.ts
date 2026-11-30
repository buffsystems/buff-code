// Buff (#973): импорт переписок с телефона и из веба — команды `imports.*` над службой импорта
// (RPC `buff.chatImport`): архив приходит частями прямо в файл на машине, дальше служба делает из
// него чаты и сама удаляет файл.
import { rpc, str, type Kit, type Ops } from "./api-kit.js"

export function importOps(kit: Kit): Ops {
  const call = async <T>(method: string, input?: unknown) =>
    rpc<T>(kit, (await kit.home()).directory, "buff.chatImport", method, input)
  return {
    // Часть архива: `seq` от 0 до `of - 1`, строго по порядку; `data` — base64.
    "imports.upload": async (args) => {
      await call("upload", {
        id: str(args, "id"),
        seq: Number(args.seq),
        of: Number(args.of),
        ...(typeof args.name === "string" ? { name: args.name } : {}),
        data: typeof args.data === "string" ? args.data : "",
      })
      return {}
    },
    "imports.start": async (args) => ({ import: await call("start", { upload: str(args, "upload_id") }) }),
    "imports.list": async () => ({ imports: await call("list") }),
    "imports.get": async (args) => ({ import: await call("get", { id: str(args, "id") }) }),
    "imports.remove": async (args) => {
      await call("remove", { id: str(args, "id") })
      return {}
    },
    "imports.memoryPrompt": async () => call<{ text: string }>("memoryPrompt"),
    "imports.memoryAdd": async (args) => call<{ added: number }>("memoryAdd", { text: str(args, "text") }),
  }
}
