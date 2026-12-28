import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createElement, type ComponentType, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ts from "typescript"

test("a missing language chunk offers a refresh in the current language without navigating or leaking the URL", async (t) => {
  const errors: string[] = []
  const requests: string[] = []
  const choices = new Map<string, () => void>()
  const children = ({ children }: { children: ReactNode }) => children
  const provider = {
    useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => "en: " + key }),
    useMessage: () => ({ error: (text: string) => errors.push(text) }),
    RiTranslate2: () => null,
    LOCALE_CODES: ["en", "zh"],
    normalizeLocale: (key: string) => key,
    changeLocale: async (key: string) => {
      requests.push(key)
      if (key === "zh") throw new Error("Failed to fetch https://old.example.test/chunk.js")
    },
    Button: "button",
    DropdownMenu: children,
    DropdownMenuTrigger: () => null,
    DropdownMenuContent: children,
    DropdownMenuItem: ({ children, onClick }: { children: string; onClick: () => void }) => {
      choices.set(children, onClick)
      return null
    },
  }
  const key = Symbol.for("console-language-switcher")
  Object.defineProperty(globalThis, key, { configurable: true, value: provider })
  t.after(() => {
    Reflect.deleteProperty(globalThis, key)
  })
  const source = ts
    .transpileModule(readFileSync(new URL("../../components/language-switcher.tsx", import.meta.url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    })
    .outputText.replace(/import \{([^}]+)\} from "([^"]+)";/g, (_, bindings: string, specifier: string) =>
      specifier === "react/jsx-runtime"
        ? `import {${bindings}} from "${import.meta.resolve(specifier)}";`
        : `const {${bindings}} = globalThis[Symbol.for("console-language-switcher")];`,
    )
  const { LanguageSwitcher } = (await import(`data:text/javascript,${encodeURIComponent(source)}`)) as {
    LanguageSwitcher: ComponentType
  }
  renderToStaticMarkup(createElement(LanguageSwitcher))
  choices.get("簡體中文")!()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(errors, ["en: Could not load this language. Refresh the page and try again."])
  choices.get("English")!()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(requests, ["zh", "en"])
  assert.equal(errors.length, 1)
})
