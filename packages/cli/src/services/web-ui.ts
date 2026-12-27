import { FSUtil } from "@opencode/util/fs-util"
import { Effect, FileSystem } from "effect"
import { HttpServerError, HttpServerRequest, HttpServerResponse } from "effect/unstable/http"
import { createHash } from "node:crypto"
import { load, type AssetMap } from "../app-assets"

export const handler = Effect.fn("cli.web-ui.handler")(function* (options?: { readonly assets?: AssetMap }) {
  const fileSystem = yield* FileSystem.FileSystem
  const assets = options?.assets
    ? Effect.succeed(options.assets)
    : yield* Effect.cached(load().pipe(Effect.provideService(FileSystem.FileSystem, fileSystem)))
  return <E, R>(api: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    api.pipe(
      Effect.catchIf(isRouteNotFound, () =>
        HttpServerRequest.HttpServerRequest.pipe(
          Effect.flatMap((request) => {
            const url = new URL(request.url, "http://localhost")
            if (url.pathname === "/api" || url.pathname.startsWith("/api/"))
              return Effect.succeed(HttpServerResponse.empty({ status: 404 }))
            return assets.pipe(Effect.flatMap((files) => serveUI(request, url, files)))
          }),
        ),
      ),
    )
})

function serveUI(request: HttpServerRequest.HttpServerRequest, url: URL, assets: AssetMap) {
  const key = url.pathname.replace(/^\//, "")
  const requested = assets[key]
  if ((key.startsWith("_assets/") || key.startsWith("icons/")) && requested === undefined)
    return Effect.succeed(HttpServerResponse.empty({ status: 404, headers: { "cache-control": "no-store" } }))
  const name = requested !== undefined ? key : "index.html"
  const file = requested ?? assets["index.html"]
  if (file === undefined) return Effect.succeed(HttpServerResponse.empty({ status: 404 }))
  if (request.method !== "GET" && request.method !== "HEAD")
    return Effect.succeed(HttpServerResponse.empty({ status: 405 }))
  const html = name === "index.html"
  const revalidate = html || name === FRAME_PAGE || name === "sw.js" || name === "registerSW.js"
  const policy = () => {
    // Buff (#1284): the empty page of a chat plugin's frame. It has an origin of its own wherever it is
    // opened, so the inline scripts the window forbids itself may run in it.
    if (name === FRAME_PAGE) return "sandbox allow-scripts"
    if (!html) return csp()
    return `${cspForHtml(typeof file === "string" ? file : Buffer.from(file).toString())}; ${frames(request)}`
  }
  const headers = {
    "content-type": FSUtil.mimeType(name),
    "cache-control": revalidate ? "no-cache" : "public, max-age=31536000, immutable",
    "content-security-policy": policy(),
    "x-content-type-options": "nosniff",
  }
  return Effect.succeed(
    request.method === "HEAD"
      ? HttpServerResponse.empty({ status: 200, headers })
      : HttpServerResponse.raw(file, { headers, contentType: headers["content-type"] }),
  )
}

function isRouteNotFound(error: unknown) {
  return error instanceof HttpServerError.HttpServerError && error.reason._tag === "RouteNotFound"
}

const FRAME_PAGE = "plugin-frame.html"

/** A frame of the window holds what the window wrote into it or the empty page, and goes nowhere else. */
function frames(request: HttpServerRequest.HttpServerRequest) {
  const host = request.headers["host"] ?? ""
  // An address the policy cannot spell (IPv6): the window's own pages, none of a stranger's.
  return `frame-src blob: data: ${/^[a-z0-9.-]+(:\d+)?$/i.test(host) ? `${host}/${FRAME_PAGE}` : "'self'"}`
}

function csp(hash = "") {
  return `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${hash ? ` 'sha256-${hash}'` : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: blob:; font-src 'self' data:; media-src 'self' data:; connect-src * data: blob:`
}

function cspForHtml(body: string) {
  const match = body.match(/<script\b(?![^>]*\bsrc\s*=)[^>]*\bid=(["'])buff-theme-boot\1[^>]*>([\s\S]*?)<\/script>/i)
  return csp(match ? createHash("sha256").update(match[2]).digest("base64") : "")
}

export * as WebUi from "./web-ui"
