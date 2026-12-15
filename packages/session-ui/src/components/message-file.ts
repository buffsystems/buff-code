import { bundledLanguagesInfo } from "shiki"
import { BuffComposerParts } from "@opencode/schema/buff-composer-parts"
import { getFilename } from "@opencode/util/path"
import type { PromptFileAttachment } from "@opencode/client/promise"

/** Buff (#1146): the number of the mark that stands for the file in the text — «1» for «[Картинка 1]». */
export function markNumber(file: PromptFileAttachment): number | undefined {
  const text = file.mention?.text
  if (!text) return undefined
  const mark = BuffComposerParts.findMarks(text)[0]
  return mark?.label === text ? mark.n : undefined
}

export function attached(file: PromptFileAttachment) {
  if (file.mention && markNumber(file) === undefined) return false
  if (file.source.type === "inline") return true
  return file.source.uri.startsWith("data:")
}

// language metadata only; grammars stay behind shiki's lazy imports
const LANGUAGE_NAMES = new Map<string, string>(
  bundledLanguagesInfo.flatMap((info) =>
    [info.id, ...(info.aliases ?? [])].map((alias) => [alias, info.name] as [string, string]),
  ),
)

// attachments carry text/plain for all text files, so the label comes from the extension;
// filename may be an absolute path, so extract the basename before looking for one
export function typeLabel(filename: string, mime: string, fallback: string) {
  if (mime === "application/pdf") return "PDF"
  const base = getFilename(filename)
  // idx 0 is a dotfile like .gitignore, not an extension
  const idx = base.lastIndexOf(".")
  const suffix = idx <= 0 ? "" : base.slice(idx + 1).toLowerCase()
  if (!suffix) return fallback
  return LANGUAGE_NAMES.get(suffix) ?? suffix.toUpperCase()
}
