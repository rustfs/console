import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window, type HTMLDetailsElement as HappyDetails } from "happy-dom"
import ts from "typescript"
import { useResource } from "@/hooks/use-resource"

type LicenseReport = {
  deploymentId: string
  status: "UNCONFIGURED" | "MISSING" | "NOT_YET_VALID" | "ACTIVE" | "EXPIRED"
  planCode: string | null
  startsAt: string | null
  expiresAt: string | null
} | null

type Props = {
  children?: React.ReactNode
  disabled?: boolean
  onClick?: () => void
  value?: string
  label?: string
  iconOnly?: boolean
}

const mocksKey = Symbol.for("support-period-test")

function loadSupportPeriod(): Promise<{ SupportPeriod: React.ComponentType }> {
  const source = readFileSync(new URL("../../components/license/support-period.tsx", import.meta.url), "utf8")
  const code = ts
    .transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, id) => `from "${import.meta.resolve(id)}"`)
    .replace(/import \{([^}]+)\} from "([^"]+)"/g, (statement, names: string, id: string) => {
      if (id.startsWith("file:")) return statement
      return names
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
        .map((name) => `const ${name} = (...args) => globalThis[Symbol.for("support-period-test")].${name}(...args)`)
        .join("\n")
    })
  return import(`data:text/javascript,${encodeURIComponent(code)}`)
}

const { SupportPeriod } = await loadSupportPeriod()

const deploymentId = "2a4d4c3e-6b65-4e92-8e8b-0f61f8f0f982"

async function mountSupportPeriod(t: TestContext, responses: LicenseReport[]) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const saved = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }

  let visibility: DocumentVisibilityState = "visible"
  Object.defineProperty(browser.document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  })

  let loads = 0
  const getServerLicense = async (): Promise<LicenseReport> => {
    loads += 1
    const next = responses.shift()
    if (next === undefined) assert.fail("Unexpected extra license request")
    return next
  }

  const mocks = {
    useTranslation: () => ({ t: (text: string) => text }),
    useAdmin: () => ({ getServerLicense }),
    useResource,
    formatDateTimeWithOffset: (value: string) => value,
    RiExternalLinkLine: () => React.createElement("svg", { "aria-hidden": true }),
    RiRefreshLine: () => React.createElement("svg", { "aria-hidden": true }),
    CopyButton: ({ label }: Props) =>
      React.createElement("button", { type: "button", title: label ?? "Copy" }, label ?? "Copy"),
    Badge: ({ children }: Props) => React.createElement("span", { "data-badge": "true" }, children),
    Button: ({ children, disabled, onClick }: Props) =>
      React.createElement("button", { type: "button", disabled, onClick }, children),
    buttonVariants: () => "",
  }
  Reflect.set(globalThis, mocksKey, mocks)

  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)

  let unmounted = false
  const unmount = async () => {
    if (unmounted) return
    unmounted = true
    await React.act(async () => root.unmount())
  }

  t.after(async () => {
    await unmount()
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })

  await React.act(async () => {
    root.render(React.createElement(SupportPeriod))
  })
  await React.act(async () => {})

  const setVisibility = async (state: DocumentVisibilityState) => {
    visibility = state
    await React.act(async () => {
      browser.document.dispatchEvent(new browser.Event("visibilitychange"))
    })
    await React.act(async () => {})
  }

  const details = () => container.querySelector<HappyDetails>("details")
  const badgeText = () => container.querySelector('[data-badge="true"]')?.textContent ?? ""

  return {
    get loads() {
      return loads
    },
    details,
    badgeText,
    setVisibility,
    unmount,
  }
}

test("SupportPeriod preserves open renewal instructions when returning to the tab before expiry", async (t) => {
  const now = Date.parse("2026-06-01T00:00:00Z")
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now })
  const active = {
    deploymentId,
    status: "ACTIVE" as const,
    planCode: "SUPPORT-PLUS",
    startsAt: "2026-01-01T00:00:00Z",
    expiresAt: "2027-01-01T00:00:00Z",
  } satisfies LicenseReport
  const expired = { ...active, status: "EXPIRED" as const } satisfies LicenseReport

  const ui = await mountSupportPeriod(t, [active, expired])
  assert.equal(ui.loads, 1)
  assert.equal(ui.badgeText(), "Coverage active")

  const renewalDetails = ui.details()
  assert.ok(renewalDetails)
  renewalDetails.open = true

  await ui.setVisibility("hidden")
  t.mock.timers.setTime(now + 30_000)
  await ui.setVisibility("visible")

  assert.equal(ui.loads, 1)
  assert.equal(ui.details(), renewalDetails)
  assert.equal(ui.details()?.open, true)

  // Simulate a suspended background tab returning after expiry.
  await ui.setVisibility("hidden")
  t.mock.timers.setTime(Date.parse(active.expiresAt))
  await ui.setVisibility("visible")

  assert.equal(ui.loads, 2)
  assert.equal(ui.badgeText(), "Expired")

  // Once expired, further tab switches do not trigger reloads.
  await ui.setVisibility("hidden")
  await ui.setVisibility("visible")
  assert.equal(ui.loads, 2)
})

test("SupportPeriod re-arms 32-bit clamped timers without reloading before a far-future expiry", async (t) => {
  const now = Date.parse("2026-06-01T00:00:00Z")
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now })
  const active = {
    deploymentId,
    status: "ACTIVE" as const,
    planCode: "SUPPORT-PLUS",
    startsAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-07-01T00:00:00Z", // 30 days (> 2_147_483_647 ms)
  } satisfies LicenseReport
  const expired = { ...active, status: "EXPIRED" as const } satisfies LicenseReport

  const ui = await mountSupportPeriod(t, [active, expired])
  const renewalDetails = ui.details()
  assert.ok(renewalDetails)
  renewalDetails.open = true

  await React.act(async () => {
    t.mock.timers.tick(2_147_483_647)
  })
  await React.act(async () => {})
  assert.equal(ui.loads, 1)
  assert.equal(ui.details()?.open, true)

  const remainingToExpiry = Date.parse(active.expiresAt) - Date.now()
  await React.act(async () => {
    t.mock.timers.tick(remainingToExpiry + 99)
  })
  await React.act(async () => {})
  assert.equal(ui.loads, 1)

  await React.act(async () => {
    t.mock.timers.tick(1)
  })
  await React.act(async () => {})
  assert.equal(ui.loads, 2)
  assert.equal(ui.badgeText(), "Expired")
})

test("SupportPeriod transitions NOT_YET_VALID credentials at startsAt via timer and visibility return", async (t) => {
  const now = Date.parse("2026-06-01T00:00:00Z")
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now })
  const future = {
    deploymentId,
    status: "NOT_YET_VALID" as const,
    planCode: "SUPPORT-PLUS",
    startsAt: "2026-06-01T00:01:00Z",
    expiresAt: "2027-06-01T00:01:00Z",
  } satisfies LicenseReport
  const active = { ...future, status: "ACTIVE" as const } satisfies LicenseReport

  const ui = await mountSupportPeriod(t, [future, active])
  assert.equal(ui.loads, 1)
  assert.equal(ui.badgeText(), "Not yet valid")

  const renewalDetails = ui.details()
  assert.ok(renewalDetails)
  renewalDetails.open = true

  await React.act(async () => {
    t.mock.timers.tick(30_000)
  })
  await ui.setVisibility("hidden")
  await ui.setVisibility("visible")
  assert.equal(ui.loads, 1)
  assert.equal(ui.details()?.open, true)

  await React.act(async () => {
    t.mock.timers.tick(30_100)
  })
  await React.act(async () => {})
  assert.equal(ui.loads, 2)
  assert.equal(ui.badgeText(), "Coverage active")
})

test("SupportPeriod reloads a suspended NOT_YET_VALID tab when visibility returns at startsAt", async (t) => {
  const now = Date.parse("2026-06-01T00:00:00Z")
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now })
  const future = {
    deploymentId,
    status: "NOT_YET_VALID" as const,
    planCode: "SUPPORT-PLUS",
    startsAt: "2026-06-01T00:01:00Z",
    expiresAt: "2027-06-01T00:01:00Z",
  } satisfies LicenseReport
  const active = { ...future, status: "ACTIVE" as const } satisfies LicenseReport

  const ui = await mountSupportPeriod(t, [future, active])
  assert.equal(ui.loads, 1)

  await ui.setVisibility("hidden")
  t.mock.timers.setTime(Date.parse(future.startsAt))
  await ui.setVisibility("visible")

  assert.equal(ui.loads, 2)
  assert.equal(ui.badgeText(), "Coverage active")
})

test("SupportPeriod does not spin timers when client clock is already past the server transition deadline", async (t) => {
  const now = Date.parse("2026-06-01T00:05:00Z")
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now })
  const skewedActive: LicenseReport = {
    deploymentId,
    status: "ACTIVE",
    planCode: "SUPPORT-PLUS",
    startsAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-06-01T00:00:00Z",
  }
  const expired: LicenseReport = { ...skewedActive, status: "EXPIRED" }

  const ui = await mountSupportPeriod(t, [skewedActive, expired])
  assert.equal(ui.loads, 1)

  await React.act(async () => {
    t.mock.timers.tick(60_000)
  })
  await React.act(async () => {})
  assert.equal(ui.loads, 1)

  await ui.setVisibility("hidden")
  await ui.setVisibility("visible")
  assert.equal(ui.loads, 2)
  assert.equal(ui.badgeText(), "Expired")
})

test("SupportPeriod re-arms a drifted timer when returning to the tab after sleep before expiry", async (t) => {
  let wallClock = Date.parse("2026-06-01T00:00:00Z")
  // Mock setTimeout and Date.now separately so OS sleep can advance wall-clock time while pausing monotonic timers.
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.mock.method(Date, "now", () => wallClock)
  const advance = async (ms: number) => {
    wallClock += ms
    await React.act(async () => {
      t.mock.timers.tick(ms)
    })
    await React.act(async () => {})
  }

  const active = {
    deploymentId,
    status: "ACTIVE" as const,
    planCode: "SUPPORT-PLUS",
    startsAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-06-01T00:10:00Z", // 10 minutes from mount
  } satisfies LicenseReport
  const expired = { ...active, status: "EXPIRED" as const } satisfies LicenseReport

  const ui = await mountSupportPeriod(t, [active, expired])
  assert.equal(ui.loads, 1)

  const renewalDetails = ui.details()
  assert.ok(renewalDetails)
  renewalDetails.open = true

  // Simulate 8 minutes of OS sleep (wall clock advances while monotonic timers stay paused), waking 2 minutes before expiry.
  await ui.setVisibility("hidden")
  wallClock += 8 * 60_000
  await ui.setVisibility("visible")

  assert.equal(ui.loads, 1)
  assert.equal(ui.details(), renewalDetails)
  assert.equal(ui.details()?.open, true)

  // Re-armed timer fires after the remaining 2 minutes + 100ms, not the original pre-sleep 10 minutes.
  await advance(2 * 60_000 + 99)
  assert.equal(ui.loads, 1)

  await advance(1)
  assert.equal(ui.loads, 2)
  assert.equal(ui.badgeText(), "Expired")
})

test("SupportPeriod cancels both prior and re-armed timers on unmount after visibility return", async (t) => {
  let wallClock = Date.parse("2026-06-01T00:00:00Z")
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.mock.method(Date, "now", () => wallClock)
  const advance = async (ms: number) => {
    wallClock += ms
    await React.act(async () => {
      t.mock.timers.tick(ms)
    })
    await React.act(async () => {})
  }

  const active = {
    deploymentId,
    status: "ACTIVE" as const,
    planCode: "SUPPORT-PLUS",
    startsAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-06-01T00:10:00Z",
  } satisfies LicenseReport

  const ui = await mountSupportPeriod(t, [active])
  assert.equal(ui.loads, 1)

  await ui.setVisibility("hidden")
  wallClock += 8 * 60_000
  await ui.setVisibility("visible")
  assert.equal(ui.loads, 1)

  await ui.unmount()

  // Advance past both the re-armed deadline (2m + 100ms) and the original pre-sleep deadline (10m + 100ms).
  await advance(11 * 60_000)
  await ui.setVisibility("hidden")
  await ui.setVisibility("visible")
  assert.equal(ui.loads, 1)
})
