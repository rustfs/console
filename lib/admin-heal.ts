import type { GetHealJobResponse } from "./admin-v5-contract"
import { parseUint64 } from "./admin-values"

export function healJobId(input: string) {
  const id = input.replace(/^healJobs\//, "")
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ? id : ""
}

export function healStatus(id: string, job: GetHealJobResponse, cursor?: string) {
  const { progress, items, nextPageToken } = job
  if (
    job.name !== "healJobs/" + id ||
    typeof job.etag !== "string" ||
    !/^"[a-f0-9]{64}"$/i.test(job.etag) ||
    !["ACCEPTED", "RUNNING", "SUCCEEDED", "FAILED", "PARTIAL", "CANCELLED"].includes(progress?.state) ||
    !Array.isArray(items) ||
    items.length > 50 ||
    (nextPageToken !== undefined && (typeof nextPageToken !== "string" || !nextPageToken || nextPageToken === cursor))
  )
    throw new Error("Invalid heal status")
  if (progress.completed !== undefined) parseUint64(progress.completed)
  return { state: progress.state, completed: progress.completed, count: items.length, nextPageToken }
}
