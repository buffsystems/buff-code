import { describe, expect, test } from "bun:test"
import { Cause } from "effect"
import { ModelListRefresh } from "@opencode/core/model-list-refresh"
import { BuffLocale } from "../src/buff/locale"

describe("why a list did not come, in words (#1143)", () => {
  test("a refused key, another error status, no answer in time, no answer at all", () => {
    expect(ModelListRefresh.reason(new Error("Failed to fetch Copilot models: 401"))).toBe(
      BuffLocale.t("The provider refused the key ({status}).", { status: 401 }),
    )
    expect(ModelListRefresh.reason(new Error("Failed to fetch Modal models: 503"))).toBe(
      BuffLocale.t("The provider answered with an error ({status}).", { status: 503 }),
    )
    expect(ModelListRefresh.reason(new Cause.TimeoutError())).toBe(BuffLocale.t("The provider did not answer in time."))
    expect(ModelListRefresh.reason(new TypeError("Unable to connect"))).toBe(
      BuffLocale.t("The provider could not be reached."),
    )
  })
})
