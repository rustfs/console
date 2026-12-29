import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { HeadBucketCommandOutput } from "@aws-sdk/client-s3"
import type { useBucketKind as UseBucketKind } from "../../hooks/use-s3-express"
import { clearBucketKindCache, getCachedBucketKind } from "../../lib/s3-express"

const mocksKey = Symbol.for("use-s3-express-bucket-kind-fixture")

const stubs: Record<string, string> = {
  "@/contexts/api-context": "export function useApiOptional() { return null }",
  "@/contexts/auth-context": "export function useAuth() { return { credentials: null } }",
  "@/contexts/s3-context": `export function useS3Optional() { return globalThis[Symbol.for("use-s3-express-bucket-kind-fixture")].client }`,
  "@/lib/config": "export const configManager = { loadConfig: async () => ({}) }",
  "@/lib/s3-control": [
    "export class S3ControlClient {}",
    "export const deleteBucketInventoryConfiguration = async () => undefined",
    "export const deleteBucketMetricsConfiguration = async () => undefined",
    "export const getBucketInventoryConfiguration = async () => undefined",
    "export const getBucketMetricsConfiguration = async () => undefined",
    "export const listBucketInventoryConfigurations = async () => undefined",
    "export const listBucketMetricsConfigurations = async () => undefined",
    "export const putBucketInventoryConfiguration = async () => undefined",
    "export const putBucketMetricsConfiguration = async () => undefined",
  ].join("\n"),
}

const source = ts
  .transpileModule(readFileSync(new URL("../../hooks/use-s3-express.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  })
  .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
    let url: string
    if (stubs[specifier]) {
      url = `data:text/javascript,${encodeURIComponent(stubs[specifier])}`
    } else if (specifier === "@/lib/s3-express") {
      url = new URL("../../lib/s3-express.ts", import.meta.url).href
    } else if (specifier.startsWith("@/")) {
      throw new Error(`Unexpected import: ${specifier}`)
    } else {
      url = import.meta.resolve(specifier)
    }
    return `from "${url}"`
  })

const { useBucketKind } = (await import(`data:text/javascript,${encodeURIComponent(source)}`)) as {
  useBucketKind: typeof UseBucketKind
}

type HookResult = ReturnType<typeof UseBucketKind>

function setup(t: TestContext) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let latest: HookResult | undefined
  const Probe = ({ bucketName }: { bucketName: string }) => {
    latest = useBucketKind(bucketName)
    return null
  }
  let mounted = true
  const unmount = async () => {
    if (!mounted) return
    mounted = false
    await act(async () => root.unmount())
  }
  t.after(async () => {
    clearBucketKindCache()
    Reflect.deleteProperty(globalThis, mocksKey)
    await unmount()
    await browser.happyDOM.close()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return {
    async render(bucketName: string) {
      await act(async () => {
        root.render(createElement(Probe, { bucketName }))
      })
    },
    unmount,
    latest: () => latest,
  }
}

test("cold bucket kind stays unknown while HeadBucket is pending, then resolves directory", async (t) => {
  const pending = Promise.withResolvers<HeadBucketCommandOutput>()
  const sent: unknown[] = []
  const client = {
    send(command: unknown) {
      sent.push(command)
      return pending.promise
    },
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, writable: true, value: { client } })
  const hook = setup(t)
  const bucketName = "logs--use1-az4--x-s3"
  await hook.render(bucketName)
  assert.equal(sent.length, 1)
  assert.equal(hook.latest()?.bucketKind, "unknown")
  assert.equal(hook.latest()?.bucketKindKnown, false)
  assert.equal(hook.latest()?.loading, true)
  assert.equal(hook.latest()?.isDirectoryBucket, false)

  await act(async () => {
    pending.resolve({
      $metadata: {},
      BucketLocationType: "AvailabilityZone",
      BucketLocationName: "use1-az4",
      BucketArn: `arn:aws:s3express:us-east-1:123456789012:bucket/${bucketName}`,
      BucketRegion: "us-east-1",
    })
    await Promise.resolve()
  })
  assert.equal(hook.latest()?.bucketKind, "directory")
  assert.equal(hook.latest()?.bucketKindKnown, true)
  assert.equal(hook.latest()?.isDirectoryBucket, true)
  assert.equal(hook.latest()?.zoneId, "use1-az4")
})

test("cold bucket kind stays unknown when HeadBucket fails instead of assuming general", async (t) => {
  const pending = Promise.withResolvers<HeadBucketCommandOutput>()
  const client = { send: () => pending.promise }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, writable: true, value: { client } })
  const hook = setup(t)
  const bucketName = "failed--use1-az4--x-s3"
  await hook.render(bucketName)
  assert.equal(hook.latest()?.bucketKind, "unknown")

  await act(async () => {
    pending.reject(new Error("HeadBucket unavailable"))
    await Promise.resolve()
  })
  assert.equal(hook.latest()?.bucketKind, "unknown")
  assert.equal(hook.latest()?.bucketKindKnown, false)
  assert.equal(hook.latest()?.loading, false)
  assert.equal(hook.latest()?.isDirectoryBucket, false)
})

test("cold bucket kind stays loading while the S3 client is still initializing", async (t) => {
  Object.defineProperty(globalThis, mocksKey, { configurable: true, writable: true, value: { client: undefined } })
  const hook = setup(t)
  const bucketName = "initializing--use1-az4--x-s3"
  await hook.render(bucketName)
  assert.equal(hook.latest()?.bucketKind, "unknown")
  assert.equal(hook.latest()?.bucketKindKnown, false)
  assert.equal(hook.latest()?.loading, true)
})

test("a HeadBucket response after unmount does not populate the bucket kind cache", async (t) => {
  const pending = Promise.withResolvers<HeadBucketCommandOutput>()
  const client = { send: () => pending.promise }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, writable: true, value: { client } })
  const hook = setup(t)
  const bucketName = "unmounted--use1-az4--x-s3"
  await hook.render(bucketName)
  await hook.unmount()
  await act(async () => {
    pending.resolve({
      $metadata: {},
      BucketLocationType: "AvailabilityZone",
      BucketLocationName: "use1-az4",
      BucketArn: `arn:aws:s3express:us-east-1:123456789012:bucket/${bucketName}`,
      BucketRegion: "us-east-1",
    })
    await Promise.resolve()
  })
  assert.equal(getCachedBucketKind(bucketName), undefined)
})
