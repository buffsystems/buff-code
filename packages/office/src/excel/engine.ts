/// <reference path="../assets.d.ts" />
export * as ExcelEngine from "./engine.js"

import { readFileSync } from "node:fs"
import * as ironcalc from "@ironcalc/wasm"
import wasm from "@ironcalc/wasm/wasm_bg.wasm" with { type: "file" }

/**
 * IronCalc — движок электронных таблиц (Rust → WebAssembly, MIT/Apache-2.0): разбор формул в
 * синтаксисе файла и вычисление по правилам Excel, с динамическими массивами. Модуль WebAssembly
 * лежит внутри buff и загружается при первом пересчёте.
 */
let ready = false

export function load(): typeof ironcalc {
  if (!ready) {
    ironcalc.initSync({ module: readFileSync(wasm) })
    ready = true
  }
  return ironcalc
}
