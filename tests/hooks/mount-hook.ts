import type { TestContext } from "node:test"
import { Window } from "happy-dom"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"

export async function mountHook<T>(t: TestContext, render: () => T) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const root = createRoot(browser.document.createElement("div") as unknown as Element)
  let current!: T
  function Probe() {
    current = render()
    return null
  }
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const update = async (action: () => void = () => root.render(createElement(Probe))) => {
    await act(action)
    await act(async () => browser.happyDOM.waitUntilComplete())
  }
  await update()
  return {
    get current() {
      return current
    },
    update,
  }
}
