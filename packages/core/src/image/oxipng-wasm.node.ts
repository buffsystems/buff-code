import { createRequire } from "node:module"

// The Node build ships no optimiser artifact of its own: where the package is not beside the
// code, the path is empty and re-encoded PNGs stay as the resizer wrote them.
export default (() => {
  try {
    return createRequire(import.meta.url).resolve("@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm")
  } catch {
    return ""
  }
})()
