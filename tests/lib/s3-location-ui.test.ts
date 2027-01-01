import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"

const enUS = JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")) as Record<
  string,
  string
>

const state = {
  serverHost: null as string | null,
  endpoint: null as string | null,
  runtimeEndpoint: false,
  copyDenied: false,
  copied: [] as string[],
  messages: [] as string[],
  enUS,
}
;(globalThis as Record<string, unknown>).__s3LocationUiTestState = state

const reactUrl = import.meta.resolve("react")
const reactJsxUrl = import.meta.resolve("react/jsx-runtime")
const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`

async function loadModule(path: string, imports: Record<string, string>) {
  const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
  const transpiled = ts
    .transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    })
    .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
      assert.ok(imports[specifier], `Unexpected import: ${specifier}`)
      return `from "${imports[specifier]}"`
    })
  const url = moduleUrl(transpiled)
  return { url, module: await import(url) }
}

const translationUrl = moduleUrl(`export const useTranslation = () => ({
  t: (key, opts) => {
    const text = globalThis.__s3LocationUiTestState.enUS[key] ?? key;
    if (!opts) return text;
    return Object.entries(opts).reduce(
      (value, [name, replacement]) => value.replaceAll("{" + name + "}", String(replacement)),
      text,
    );
  },
});`)
const buttonUrl = moduleUrl(`import * as React from ${JSON.stringify(reactUrl)};
  export function Button({ children, variant, size, className, ...props }) {
    void variant;
    void size;
    void className;
    return React.createElement("button", props, children);
  }`)
const copyImports = {
  "@/lib/clipboard": moduleUrl(`export async function copyToClipboard(value) {
    if (globalThis.__s3LocationUiTestState.copyDenied) throw new Error("Clipboard denied");
    globalThis.__s3LocationUiTestState.copied.push(value);
  }`),
  "@/lib/feedback/message": moduleUrl(`export const useMessage = () => ({
    success: (message) => globalThis.__s3LocationUiTestState.messages.push(message),
    error: (message) => globalThis.__s3LocationUiTestState.messages.push(message),
  });`),
}
const copyButton = await loadModule("components/copy-button.tsx", {
  react: reactUrl,
  "react/jsx-runtime": reactJsxUrl,
  "react-i18next": translationUrl,
  "@remixicon/react": moduleUrl(`export const RiFileCopyLine = () => null;`),
  "@/components/ui/button": buttonUrl,
  ...copyImports,
})
const locationHook = await loadModule("hooks/use-s3-location.ts", {
  react: reactUrl,
  "@/contexts/s3-context": moduleUrl(`export const useS3Ready = () => ({
    client: null,
    serverHost: globalThis.__s3LocationUiTestState.serverHost,
    endpoint: globalThis.__s3LocationUiTestState.endpoint,
    runtimeEndpoint: globalThis.__s3LocationUiTestState.runtimeEndpoint,
    isReady: true,
    usesDefaultEndpoint: false,
  });`),
  "@/lib/s3-location": new URL("../../lib/s3-location.ts", import.meta.url).href,
})
const identifierList = await loadModule("components/s3-identifier-list.tsx", {
  react: reactUrl,
  "react/jsx-runtime": reactJsxUrl,
  "react-i18next": translationUrl,
  "@/components/copy-button": copyButton.url,
  "@/lib/utils": moduleUrl(`export const cn = (...values) => values.filter(Boolean).join(" ");`),
})
const objectIdentifiers = await loadModule("components/object/identifiers.tsx", {
  react: reactUrl,
  "react/jsx-runtime": reactJsxUrl,
  "react-i18next": translationUrl,
  "@/components/s3-identifier-list": identifierList.url,
  "@/hooks/use-s3-location": locationHook.url,
})
const { ObjectIdentifiers } = objectIdentifiers.module as {
  ObjectIdentifiers: React.ComponentType<{ bucketName: string; objectKey: string; etag?: string; canShare?: boolean }>
}
const bucketIdentifiers = await loadModule("components/buckets/identifiers.tsx", {
  react: reactUrl,
  "react/jsx-runtime": reactJsxUrl,
  "react-i18next": translationUrl,
  "@/components/s3-identifier-list": identifierList.url,
  "@/hooks/use-s3-location": locationHook.url,
})
const { BucketIdentifiers } = bucketIdentifiers.module as {
  BucketIdentifiers: React.ComponentType<{ bucketName: string }>
}

const addressActions = await loadModule("components/buckets/address-actions.tsx", {
  "react/jsx-runtime": reactJsxUrl,
  "react-i18next": translationUrl,
  "@remixicon/react": moduleUrl(
    "export const RiFileCopyLine = () => null, RiArrowDownSLine = () => null, RiInformationLine = () => null;",
  ),
  "@/components/buckets/identifiers": bucketIdentifiers.url,
  "@/components/ui/button": buttonUrl,
  "@/components/dialog": moduleUrl(`
    export const Dialog = ({children}) => children, DialogTrigger = Dialog, DialogContent = Dialog,
      DialogBody = Dialog, DialogHeader = Dialog, DialogTitle = Dialog, DialogDescription = Dialog;`),
  "@/components/ui/dropdown-menu": moduleUrl(`import * as React from ${JSON.stringify(reactUrl)};
    export const DropdownMenu = ({children}) => children, DropdownMenuTrigger = DropdownMenu, DropdownMenuContent = DropdownMenu;
    export const DropdownMenuItem = (props) => React.createElement("button", { ...props, role: "menuitem" });`),
  ...copyImports,
})
const { BucketAddressActions } = addressActions.module as {
  BucketAddressActions: React.ComponentType<{ bucketName: string; managementOnly?: boolean }>
}

type TestButton = { textContent: string | null; getAttribute(name: string): string | null; click(): void }

async function mount(
  t: TestContext,
  endpoint: string | null,
  serverHost: string | null = "https://console.example.test",
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  state.serverHost = serverHost
  state.endpoint = endpoint
  state.runtimeEndpoint = false
  state.copyDenied = false
  state.copied = []
  state.messages = []
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return {
    container,
    async render(element: React.ReactElement) {
      await React.act(async () => root.render(element))
    },
    buttons(): TestButton[] {
      return Array.from(container.querySelectorAll("button")) as unknown as TestButton[]
    },
    async click(button: TestButton) {
      await React.act(async () => button.click())
    },
  }
}

test("S3 context exposes the configured host and endpoint for identifier views", () => {
  const source = readFileSync("contexts/s3-context.tsx", "utf8")
  assert.match(source, /serverHost: siteConfig\.serverHost/)
  assert.match(source, /serverHost: currentLocation\?\.serverHost \?\? null/)
  assert.match(source, /endpoint: siteConfig\.s3\.endpoint/)
  assert.match(source, /endpoint: currentLocation\?\.endpoint \?\? null/)
})

test("object identifiers copy only S3 URI and ARN without building a data URL", async (t) => {
  const ui = await mount(t, "https://objects.example.test/s3/")
  await ui.render(React.createElement(ObjectIdentifiers, { bucketName: "team", objectKey: "a b/c+中文 %.txt" }))

  const text = ui.container.textContent ?? ""
  assert.match(text, /S3 URI/)
  assert.match(text, /s3:\/\/team\/a b\/c\+中文 %\.txt/)
  assert.match(text, /ARN/)
  assert.match(text, /arn:aws:s3:::team\/a b\/c\+中文 %\.txt/)
  assert.doesNotMatch(text, /Object URL/)
  assert.doesNotMatch(text, /https:\/\/objects\.example\.test\/s3\/team\/a%20b\/c%2B%E4%B8%AD%E6%96%87%20%25\.txt/)
  assert.doesNotMatch(text, /Copying the address does not grant access\./)
  assert.equal(ui.container.querySelectorAll("dl dt").length, 2)
  assert.equal(ui.container.querySelectorAll("dl dd [dir='ltr']").length, 2)

  const buttons = ui.buttons()
  assert.deepEqual(
    buttons.map((button) => button.getAttribute("title")),
    ["Copy S3 URI", "Copy ARN"],
  )
  for (const button of buttons) await ui.click(button)
  assert.deepEqual(state.copied, ["s3://team/a b/c+中文 %.txt", "arn:aws:s3:::team/a b/c+中文 %.txt"])
})

test("ETag copies exactly as returned and external sharing is unavailable", async (t) => {
  const ui = await mount(t, "https://objects.example.test")
  const props = { bucketName: "team", objectKey: "test", etag: '"abc-2"' }
  await ui.render(React.createElement(ObjectIdentifiers, props))
  assert.doesNotMatch(ui.container.textContent ?? "", /Use Share/)
  const button = ui.buttons().find((button) => button.getAttribute("title") === "Copy ETag")
  assert.ok(button)
  await ui.click(button)
  assert.deepEqual(state.copied, [props.etag])
  await ui.render(React.createElement(ObjectIdentifiers, { ...props, etag: undefined }))
  assert.doesNotMatch(ui.container.textContent ?? "", /Use Share/)
  assert.doesNotMatch(ui.container.textContent ?? "", /ETag/)
})

test("object identifiers omit the Console proxy URL", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/proxy/"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const ui = await mount(t, "https://console.example.test", "https://console.example.test")
  await ui.render(React.createElement(ObjectIdentifiers, { bucketName: "team", objectKey: "a.txt" }))

  assert.doesNotMatch(ui.container.textContent ?? "", /https:\/\/console\.example\.test\/proxy\/team\/a\.txt/)
})

test("object identifiers never offer a runtime S3 endpoint even on the management origin", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/proxy"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const ui = await mount(t, "https://console.example.test")
  state.runtimeEndpoint = true
  await ui.render(React.createElement(ObjectIdentifiers, { bucketName: "team", objectKey: "a.txt" }))
  const copyUrl = ui.buttons().find((button) => button.getAttribute("title") === "Copy Object URL")
  assert.equal(copyUrl, undefined)
  assert.deepEqual(state.copied, [])
})

test("object identifiers omit external S3 endpoints", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/proxy"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const ui = await mount(t, "https://s3.example.test/s3", "https://console.example.test")
  await ui.render(React.createElement(ObjectIdentifiers, { bucketName: "team", objectKey: "a.txt" }))

  const text = ui.container.textContent ?? ""
  assert.doesNotMatch(text, /https:\/\/s3\.example\.test\/s3\/team\/a\.txt/)
  assert.doesNotMatch(text, /proxy/)
})

test("object identifiers hide the object URL for dot-segment keys", async (t) => {
  const ui = await mount(t, "https://objects.example.test/s3")
  await ui.render(React.createElement(ObjectIdentifiers, { bucketName: "team", objectKey: "../public/secret.txt" }))

  const text = ui.container.textContent ?? ""
  assert.match(text, /s3:\/\/team\/\.\.\/public\/secret\.txt/)
  assert.match(text, /arn:aws:s3:::team\/\.\.\/public\/secret\.txt/)
  assert.doesNotMatch(text, /Object URL/)
  assert.doesNotMatch(text, /Copying the address does not grant access\./)
  assert.deepEqual(
    ui.buttons().map((button) => button.getAttribute("title")),
    ["Copy S3 URI", "Copy ARN"],
  )
})

test("object identifiers omit the object URL and policy note when the endpoint is unavailable", async (t) => {
  const ui = await mount(t, null)
  await ui.render(React.createElement(ObjectIdentifiers, { bucketName: "archive", objectKey: "object.txt" }))

  const text = ui.container.textContent ?? ""
  assert.match(text, /s3:\/\/archive\/object\.txt/)
  assert.match(text, /arn:aws:s3:::archive\/object\.txt/)
  assert.doesNotMatch(text, /Object URL/)
  assert.doesNotMatch(text, /Copying the address does not grant access\./)
  assert.deepEqual(
    ui.buttons().map((button) => button.getAttribute("title")),
    ["Copy S3 URI", "Copy ARN"],
  )
})

test("object identifiers render nothing without an object key", async (t) => {
  const ui = await mount(t, "https://objects.example.test")
  await ui.render(React.createElement(ObjectIdentifiers, { bucketName: "archive", objectKey: "" }))

  assert.equal(ui.container.innerHTML, "")
})

test("bucket identifiers hide the URL and API hint when the endpoint is unavailable", async (t) => {
  const ui = await mount(t, null)
  await ui.render(React.createElement(BucketIdentifiers, { bucketName: "archive" }))

  const text = ui.container.textContent ?? ""
  assert.match(text, /s3:\/\/archive/)
  assert.match(text, /arn:aws:s3:::archive/)
  assert.doesNotMatch(text, /Bucket API URL/)
  assert.doesNotMatch(text, /This S3 API address does not grant access or open the Console\./)
  assert.deepEqual(
    ui.buttons().map((button) => button.getAttribute("title")),
    ["Copy S3 URI", "Copy ARN"],
  )
})

test("bucket identifiers render copyable bucket API URL, S3 URI, and ARN", async (t) => {
  const ui = await mount(t, "https://objects.example.test:9443/s3/")
  await ui.render(React.createElement(BucketIdentifiers, { bucketName: "archive" }))

  const text = ui.container.textContent ?? ""
  assert.match(text, /Bucket API URL/)
  assert.match(text, /https:\/\/objects\.example\.test:9443\/s3\/archive/)
  assert.match(text, /s3:\/\/archive/)
  assert.match(text, /arn:aws:s3:::archive/)
  assert.match(text, /This S3 API address does not grant access or open the Console\./)
  assert.equal(ui.container.querySelectorAll("dl dt").length, 3)
  assert.equal(ui.container.querySelectorAll("dl dd [dir='ltr']").length, 3)

  const buttons = ui.buttons()
  assert.deepEqual(
    buttons.map((button) => button.getAttribute("title")),
    ["Copy Bucket API URL", "Copy S3 URI", "Copy ARN"],
  )
  for (const button of buttons) await ui.click(button)
  assert.deepEqual(state.copied, [
    "https://objects.example.test:9443/s3/archive",
    "s3://archive",
    "arn:aws:s3:::archive",
  ])
  assert.deepEqual(state.messages, ["Copy Success", "Copy Success", "Copy Success"])
})

test("bucket address menu copies the same identifiers as the info dialog and follows bucket changes", async (t) => {
  const ui = await mount(t, "https://objects.example.test:9443/s3/")
  await ui.render(React.createElement(BucketAddressActions, { bucketName: "archive" }))
  const menu = () => ui.buttons().filter((button) => button.getAttribute("role") === "menuitem")
  assert.match(ui.container.textContent ?? "", /Bucket information/)
  assert.deepEqual(
    menu().map((item) => item.textContent),
    ["Copy Bucket API URL", "Copy S3 URI", "Copy ARN"],
  )
  for (const item of menu()) await ui.click(item)
  assert.deepEqual(state.copied, [
    "https://objects.example.test:9443/s3/archive",
    "s3://archive",
    "arn:aws:s3:::archive",
  ])

  await ui.render(React.createElement(BucketAddressActions, { bucketName: "photos" }))
  await ui.click(menu()[0])
  assert.equal(state.copied.at(-1), "https://objects.example.test:9443/s3/photos")
  assert.deepEqual(state.messages, Array(4).fill("Copy Success"))
})

test("the bucket menu omits unavailable API addresses and reports clipboard failure", async (t) => {
  const ui = await mount(t, null)
  await ui.render(React.createElement(BucketAddressActions, { bucketName: "archive" }))
  const menu = ui.buttons().filter((button) => button.getAttribute("role") === "menuitem")
  assert.deepEqual(
    menu.map((item) => item.textContent),
    ["Copy S3 URI", "Copy ARN"],
  )
  state.copyDenied = true
  await ui.click(menu[0])
  assert.deepEqual(state.copied, [])
  assert.deepEqual(state.messages, ["Copy Failed"])
})

test("the object browser can copy bucket identifiers without resolving an S3 data address", async (t) => {
  const ui = await mount(t, "https://objects.example.test:9443/s3/")
  await ui.render(React.createElement(BucketAddressActions, { bucketName: "archive", managementOnly: true }))
  const menu = ui.buttons().filter((button) => button.getAttribute("role") === "menuitem")
  assert.deepEqual(
    menu.map((item) => item.textContent),
    ["Copy S3 URI", "Copy ARN"],
  )
  assert.doesNotMatch(ui.container.textContent ?? "", /Bucket API URL|objects\.example\.test/)
})
