// #1042: the mark's hidden word is positioned absolutely; anchored to the mark itself it stays inside
// the scrolled list — anchored to the sidebar it stood below the window and the whole window scrolled.
import { expect, test } from "bun:test"
import { english } from "../../i18n/i18n"
import { I18nProvider } from "../../i18n/provider"
import { render } from "../../test/render"
import { SessionStatusIcon } from "./status-icon"

const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

test("the hidden state word is anchored to its own mark, not to the sidebar", () => {
  const view = render(
    <I18nProvider storage={storage} initial={{ locale: "en", dictionary: english }}>
      <SessionStatusIcon status={{ kind: "done", label: "Done" }} />
    </I18nProvider>,
  )
  const word = view.element.querySelector(".sr-only")
  expect(word?.textContent).toBe("Done")
  expect(word?.parentElement?.classList.contains("relative")).toBe(true)
  view.unmount()
})
