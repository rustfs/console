// Adds NEXT_PUBLIC_API_PREFIX to the request path AFTER SigV4 signing for
// AWS SDK v3 clients (@aws-sdk/client-s3, @aws-sdk/client-sts). The signed
// canonical-request URI stays un-prefixed; the wire request carries the
// prefix so a reverse proxy can route it to the rustfs origin while
// rustfs's signature verification (which sees the un-prefixed path after
// the proxy strips the prefix) still matches.
//
// Used because AWS SDK v3's SigV4 signer has no strip-on-sign hook. For
// our custom AwsClient (lib/aws4fetch.ts) we instead patch the signer
// directly to strip the prefix before computing the canonical string.

import type { resolveAwsEndpoint } from "./api-prefix"

type AwsEndpoint = ReturnType<typeof resolveAwsEndpoint>

// The SDK presigner bypasses the signing middleware. Bind its routing decision
// to the same client so changing a saved endpoint cannot affect an old request.
const routes = new WeakMap<MiddlewareClient, AwsEndpoint>()

export function clientApiPrefix(client: MiddlewareClient): string {
  return routes.get(client)?.prefix ?? ""
}

export function addApiPrefixToPath(path: string, prefix: string, bucket?: string): string {
  // In a path-style SDK request the first segment can be a bucket named
  // exactly like the proxy mount. It must survive the proxy rewrite.
  const startsWithBucket = bucket && (path === `/${bucket}` || path.startsWith(`/${bucket}/`))
  if (!startsWithBucket && (path === prefix || path.startsWith(`${prefix}/`))) return path
  return prefix + path
}

export function prefixPresignedUrl(client: MiddlewareClient, url: string, bucket?: string): string {
  const route = routes.get(client)
  if (!route) return url
  const parsed = new URL(url)
  if (parsed.origin !== new URL(route.endpoint).origin) return url
  parsed.pathname = addApiPrefixToPath(parsed.pathname, route.prefix, bucket)
  return parsed.toString()
}

// AWS SDK middleware types are generic over per-client Input/Output unions, so
// a structurally-typed wrapper that's compatible with both S3Client and STSClient
// requires `any` here. Narrowing inside the middleware body keeps it safe.
interface MiddlewareClient {
  middlewareStack: {
    addRelativeTo: (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      mw: any,
      opts: { name: string; relation: "before" | "after"; toMiddleware: string; override?: boolean },
    ) => void
  }
}

type FinalizeArgs = { input?: { Bucket?: string }; request?: { path?: string } & Record<string, unknown> }

export function addApiPrefixMiddleware(client: MiddlewareClient, route: AwsEndpoint): void {
  if (!route.prefix) return
  routes.set(client, route)

  client.middlewareStack.addRelativeTo(
    (next: (args: FinalizeArgs) => Promise<unknown>) => async (args: FinalizeArgs) => {
      const request = args?.request
      if (request && typeof request.path === "string") {
        request.path = addApiPrefixToPath(request.path, route.prefix, args.input?.Bucket)
      }
      return next(args)
    },
    {
      name: "addRustfsApiPrefix",
      relation: "after",
      toMiddleware: "awsAuthMiddleware",
    },
  )
}
