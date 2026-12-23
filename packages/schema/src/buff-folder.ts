export * as BuffFolder from "./buff-folder.js"

// Buff (#1235): paths of whatever machine runs Buff Code, read on any other. The form of an absolute
// path says whose it is: `C:\…`, `C:/…` and `\\server\…` are Windows, where both signs separate.
// Anywhere else `\` is a legal sign of a name and never cuts it.
export const isWindows = (directory: string): boolean => /^([a-z]:[\\/]|\\\\)/i.test(directory)

/** The folder's own name; a root, which has none, is named by itself: `C:`, `/`. */
export const nameOf = (directory: string): string =>
  directory.split(isWindows(directory) ? /[\\/]/ : "/").findLast(Boolean) ?? directory

/** A path inside `root` as clients read it — through `/`. */
export const slashed = (root: string, inside: string): string =>
  isWindows(root) ? inside.replaceAll("\\", "/") : inside
