import { randomUUID } from "node:crypto"
import { Effect, FileSystem } from "effect"
import { nativeT } from "../native/translations"

/** A piece of a picked file: `length` bytes from `offset`, fewer at the file's end. */
export type FilePiece = { offset: number; length: number }

/** The window reads only the files its person picked, until it releases the selection. */
export function createPickedFileAuthorizations(
  read: (path: string, piece: FilePiece) => Effect.Effect<Uint8Array<ArrayBuffer>, unknown>,
) {
  const selections = new Map<string, { sender: number; paths: Set<string> }>()

  return {
    add(sender: number, paths: string[]) {
      const token = randomUUID()
      selections.set(token, { sender, paths: new Set(paths) })
      return token
    },
    read: Effect.fn("DesktopFiles.readPickedFile")(function* (
      sender: number,
      token: string,
      path: string,
      piece: FilePiece,
    ) {
      const selection = selections.get(token)
      if (selection?.sender !== sender || !selection.paths.has(path))
        throw new Error(nativeT("desktop.picker.error.notSelected"))
      return yield* read(path, piece)
    }),
    release(sender: number, token: string) {
      if (selections.get(token)?.sender === sender) selections.delete(token)
    },
  }
}

export function readFilePiece(filePath: string, piece: FilePiece) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* fs.open(filePath, { flag: "r" })
      yield* file.seek(FileSystem.Size(piece.offset), "start")
      const bytes = new Uint8Array(piece.length)
      let filled = 0
      while (filled < bytes.byteLength) {
        const read = Number(yield* file.read(bytes.subarray(filled)))
        if (read === 0) break
        filled += read
      }
      return bytes.slice(0, filled)
    }),
  )
}
