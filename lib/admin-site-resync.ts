import type { SiteReplicationResyncResponse } from "@/types/site-replication"
import { siteId } from "./admin-site-actions"
import { directoryId } from "./admin-directory"
import { checkPage, pageQuery } from "./admin-listings"
import { listingTimestamp, parseUint64, validEtag } from "./admin-values"
import type { GetSiteResyncResponse } from "./admin-v5-contract"

const states = {
  PENDING: "pending",
  RUNNING: "running",
  CANCELLING: "canceling",
  CANCELLED: "canceled",
  FAILED: "failed",
  CONFLICT: "conflict",
  COMPLETED: "completed",
  UNKNOWN: "unknown",
} as const

function expect(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid site resync response")
}

function state(value: keyof typeof states) {
  expect(typeof value === "string" && Object.hasOwn(states, value))
  return states[value]
}

type Position = {
  offset: bigint
  after: string
  tokens: string[]
}

type Page = {
  etag: string
  peer: string
  id: string
  total: bigint
  current: Position
  next?: Position
}

export function siteResyncReader(
  supported: () => Promise<boolean>,
  get: (id: string, query: URLSearchParams) => Promise<GetSiteResyncResponse>,
  writes?: {
    create: (peer: string) => Promise<GetSiteResyncResponse | undefined>
    canCancel: () => Promise<boolean>
    cancel: (id: string, etag: string) => Promise<GetSiteResyncResponse>
  },
) {
  // Tokens stay bound to the authenticated client and the exact page that supplied them.
  const pages = new WeakMap<SiteReplicationResyncResponse, Page>()
  const first: Position = { offset: 0n, after: "", tokens: [] }
  async function read(peer: string, previous: SiteReplicationResyncResponse, view: "refresh" | "poll" | "next") {
    const page = pages.get(previous)
    const id = previous.resyncId
    if (previous.nativePage || page) expect(page && page.peer === peer && page.id === id)
    if (!(await supported())) {
      expect(!page)
      return undefined
    }
    expect(typeof id === "string" && /^[-A-Za-z0-9_.]{1,255}$/.test(id) && id !== "." && id !== "..")
    directoryId(peer)
    const position = view === "next" ? page?.next : view === "poll" && page ? page.current : first
    expect(position)
    const wire = await get(id, pageQuery({ pageSize: 50, pageToken: position.tokens.at(-1) }))
    return project(peer, id, wire, position, page, page && view === "poll" ? previous : undefined)
  }

  async function create(peer: string) {
    const wire = await writes?.create(siteId(peer))
    if (wire === undefined) return undefined
    const id = siteId(wire?.name?.slice("siteResyncs/".length))
    return project(peer, id, wire, first)
  }

  async function cancel(peer: string, previous: SiteReplicationResyncResponse) {
    const page = pages.get(previous)
    if (previous.nativePage || page) expect(page && page.peer === peer && page.id === previous.resyncId)
    if (!writes || !(await writes.canCancel())) return undefined
    // Only the reader that owns this page can target its immutable job and revision.
    expect(page && page.peer === siteId(peer) && (previous.state === "running" || previous.state === "pending"))
    const wire = await writes.cancel(page.id, page.etag)
    const result = project(peer, page.id, wire, first, page)
    expect(result.state === "canceling" || result.state === "canceled")
    return result
  }

  function project(
    peer: string,
    id: string,
    wire: GetSiteResyncResponse,
    position: Position,
    page?: Page,
    previous?: SiteReplicationResyncResponse,
  ) {
    const query = { pageSize: 50, pageToken: position.tokens.at(-1) }
    expect(wire?.name === `siteResyncs/${id}` && wire.site === `replicationSites/${peer}` && validEtag(wire.etag))
    expect(wire.progress && Array.isArray(wire.buckets))
    const { progress, nextPageToken: token } = wire
    checkPage(query, wire.buckets.length, token)
    const totalBuckets = parseUint64(progress.total)
    const completedBuckets = parseUint64(progress.completed)
    const pendingBuckets = parseUint64(wire.pendingBuckets)
    const runningBuckets = parseUint64(wire.runningBuckets)
    const failedBuckets = parseUint64(wire.failedBuckets)
    const canceledBuckets = parseUint64(wire.canceledBuckets)
    expect(totalBuckets === completedBuckets + pendingBuckets + runningBuckets + failedBuckets + canceledBuckets)
    expect(!page || page.total === totalBuckets)
    const end = position.offset + BigInt(wire.buckets.length)
    expect(end <= totalBuckets && (wire.buckets.length > 0 || totalBuckets === 0n))
    if (end === totalBuckets) expect(token === undefined)
    else expect(token !== undefined && token.trim() === token && !position.tokens.includes(token))
    const issue = progress.lastError
    expect(
      failedBuckets > 0n ? issue?.field === "buckets" && issue.reason === "REPLICATION_FAILED" : issue === undefined,
    )
    // A poll may advance progress, but keeps its immutable slice of the same manifest.
    if (previous) expect(wire.buckets.length === previous.buckets.length)
    const remaining = {
      pending: pendingBuckets,
      running: runningBuckets,
      completed: completedBuckets,
      canceled: canceledBuckets,
      failed: failedBuckets,
    }
    let after = position.after
    const buckets = wire.buckets.map((row, index) => {
      expect(directoryId(row?.bucket) > after)
      if (previous) expect(row.bucket === previous.buckets[index].bucket)
      after = row.bucket
      const status = state(row.state)
      const group =
        status === "pending" || status === "running" || status === "completed" || status === "canceled"
          ? status
          : "failed"
      expect(--remaining[group] >= 0n)
      if (status === "conflict") expect(row.reason === "RESYNC_CONFLICT")
      else expect(row.reason === "REPLICATION_FAILED" || (row.reason === undefined && status !== "failed"))
      return {
        bucket: row.bucket,
        status,
        errorDetail: row.reason ?? "",
        replicatedObjects: parseUint64(row.replicatedObjects),
        failedObjects: parseUint64(row.failedObjects),
        replicatedBytes: parseUint64(row.replicatedBytes),
        failedBytes: parseUint64(row.failedBytes),
        updatedAt: listingTimestamp(row.updateTime) || undefined,
      }
    })
    const result: SiteReplicationResyncResponse = {
      nativePage: { first: totalBuckets ? position.offset + 1n : 0n, last: end },
      resyncId: id,
      opType: "status",
      status: failedBuckets > 0n ? "failed" : "success",
      state: state(progress.state),
      totalBuckets,
      completedBuckets,
      pendingBuckets,
      runningBuckets,
      failedBuckets,
      canceledBuckets,
      replicatedObjects: parseUint64(wire.replicatedObjects),
      failedObjects: parseUint64(wire.failedObjects),
      replicatedBytes: parseUint64(wire.replicatedBytes),
      failedBytes: parseUint64(wire.failedBytes),
      updatedAt: listingTimestamp(progress.updateTime) || undefined,
      errorDetail: "",
      buckets,
      hasMoreBuckets: token !== undefined,
    }
    for (const field of ["replicatedObjects", "failedObjects", "replicatedBytes", "failedBytes"] as const) {
      const subtotal = buckets.reduce((sum, row) => sum + row[field], 0n)
      // The server saturates whole-job totals at u64::MAX.
      const saturated = subtotal > 0xffff_ffff_ffff_ffffn ? 0xffff_ffff_ffff_ffffn : subtotal
      expect(saturated <= result[field] && (BigInt(buckets.length) !== totalBuckets || saturated === result[field]))
    }
    pages.set(result, {
      etag: wire.etag,
      peer,
      id,
      total: totalBuckets,
      current: position,
      next: token ? { offset: end, after, tokens: [...position.tokens, token] } : undefined,
    })
    return result
  }
  return Object.assign(read, { create, cancel })
}
