"use client"

import { useEffect, useRef, useState } from "react"
import type { IamBatchReceipt } from "@/lib/admin-iam-batches"

type Complete = (failedIndices: number[], conflictIndices: number[]) => void | Promise<void>
type Job = { receipt: IamBatchReceipt; complete: Complete }
type State = { session: object; job?: Job; phase: "busy" | "pending" | "failed" | "unconfirmed" | "conflict" }

export function useIamBatch(session: object) {
  const active = useRef<AbortController | null>(null)
  const waiting = useRef<Job | undefined>(undefined)
  const [current, setCurrent] = useState<State>()
  const state = current?.session === session ? current : undefined
  useEffect(() => {
    return () => {
      active.current?.abort()
      active.current = null
      waiting.current = undefined
    }
  }, [session])

  async function watch(start: () => Promise<Job>) {
    if (active.current || waiting.current !== state?.job) return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setCurrent({ session, job: state?.job, phase: "busy" })
    try {
      const job = await start()
      if (signal.aborted) return
      waiting.current = job
      setCurrent({ session, job, phase: "busy" })
      // Reading an existing operation is the only retry after an uncertain response.
      for (let attempt = 0; attempt < 6; attempt++) {
        if (signal.aborted) return
        const result = await job.receipt.check(signal).catch(() => undefined)
        if (signal.aborted) return
        if (!result) {
          setCurrent({ session, job, phase: "failed" })
          return
        }
        if (result.done) {
          if (result.unconfirmed) {
            setCurrent({ session, job, phase: "unconfirmed" })
            return
          }
          const conflicts = result.conflictIndices ?? []
          if (conflicts.length) {
            // Keep failed rows visible, but require a new selection before another write.
            setCurrent({ session, job, phase: "conflict" })
          } else {
            waiting.current = undefined
            setCurrent(undefined)
          }
          await job.complete(result.failedIndices, conflicts)
          return
        }
        if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 500))
      }
      setCurrent({ session, job, phase: "pending" })
    } catch (error) {
      if (signal.aborted) return
      waiting.current = undefined
      setCurrent(undefined)
      throw error
    } finally {
      if (!signal.aborted) active.current = null
    }
  }

  return {
    name: state?.job?.receipt.name,
    busy: state?.phase === "busy",
    pending: !!state,
    failed: state?.phase === "failed",
    unconfirmed: state?.phase === "unconfirmed",
    conflict: state?.phase === "conflict",
    async run(submit: () => Promise<IamBatchReceipt>, complete: Complete) {
      if (state) return
      await watch(async () => ({ receipt: await submit(), complete }))
    },
    reconcile(reload: () => void) {
      if (!state?.job || waiting.current !== state.job || active.current) return
      if (state.phase !== "unconfirmed" && state.phase !== "failed" && state.phase !== "conflict") return
      reload()
      waiting.current = undefined
      setCurrent(undefined)
    },
    async refresh() {
      const job = state?.job
      if (job && (state.phase === "pending" || state.phase === "failed")) await watch(async () => job)
    },
  }
}
