"use client"

import { useEffect, useMemo, useSyncExternalStore } from "react"
import {
  applyObservation,
  blocksAction,
  canSubmit,
  selectObservation,
  sendAction,
  storedReceiptMatches,
  targetsMatch,
  type Attempt,
  type RecoveryTarget,
  type Snapshot,
} from "@/lib/recovery-actions"
import { asRecoveryError, RecoveryError, type RecoveryClient } from "@/lib/recovery"
import { randomUUID } from "@/lib/functions"
import type { MrfAction, MrfObservation } from "@/types/recovery"

export function createRecoveryActions(client: RecoveryClient, enabled: boolean) {
  let attempts: Attempt[] = []
  let mounted = false
  let write = false
  let reading: AbortController | undefined
  const listeners = new Set<() => void>()
  const publish = (entry: Attempt) => {
    if (!mounted) return
    const next = attempts.findIndex((item) => item.localId === entry.localId)
    attempts = next < 0 ? [entry, ...attempts] : attempts.map((item) => (item.localId === entry.localId ? entry : item))
    for (const listener of listeners) listener()
  }

  const reconcile = async (entry: Attempt) => {
    if (!mounted || !enabled || reading || write || document.hidden) return
    const current = attempts.find((a) => a.localId === entry.localId)
    if (!current) return
    const controller = new AbortController()
    reading = controller
    const { signal } = controller
    const { command, target } = current
    publish({ ...current, checking: true })
    let next = current
    try {
      if (current.receipt === "unknown" && command.expectedRevision && command.request.requestId) {
        try {
          const receipt = await client.actionReceipt(command, signal)
          next = { ...next, receiptError: undefined }
          if (storedReceiptMatches(command, receipt))
            next = { ...next, receipt: "acknowledged", source: "receipt", error: undefined }
          else if (receipt.action) next = { ...next, receiptError: new RecoveryError("conflict") }
        } catch (error) {
          next = { ...next, receiptError: asRecoveryError(error) }
        }
      }
      if (signal.aborted) return
      try {
        const result = await client.mrfGet(target.nodeId, target.responsibilityId, signal)
        next = applyObservation(next, result)
        return result
      } catch (error) {
        next = { ...next, observation: "unavailable", readError: asRecoveryError(error) }
      }
    } finally {
      if (reading === controller) reading = undefined
      publish({ ...next, checking: false })
    }
  }

  const submit = async (
    original: Snapshot,
    request: MrfAction,
    authorize: () => Promise<boolean>,
    onChanged: (value?: MrfObservation) => void,
  ) => {
    if (
      !enabled ||
      !mounted ||
      write ||
      reading ||
      attempts.some((a) => targetsMatch(a.target, original) && blocksAction(a))
    )
      return
    write = true
    const target = structuredClone(original)
    const command = structuredClone(request)
    const entry: Attempt = { localId: randomUUID(), target, command, receipt: "preflight", observation: "unread" }
    const controller = new AbortController()
    reading = controller
    publish(entry)
    let observed: MrfObservation | undefined
    try {
      const state = await client.mrfGet(target.nodeId, target.responsibilityId, controller.signal)
      const current = selectObservation(state, target)
      if (!canSubmit(target, command, state)) {
        publish({
          ...entry,
          receipt: "not_sent",
          observation: "changed",
          latest: current.responsibility,
          observedAtMs: current.observedAtMs,
          error: new RecoveryError("conflict"),
        })
        return
      }
      if (!(await authorize())) throw new RecoveryError("denied")
      if (!mounted || controller.signal.aborted || document.hidden) throw new RecoveryError("cancelled")
      reading = undefined
      const sending: Attempt = { ...entry, receipt: "sending" }
      publish(sending)
      const result = await sendAction(client, sending)
      publish(result)
      write = false
      observed = await reconcile(result)
    } catch (error) {
      publish({ ...entry, receipt: "not_sent", error: asRecoveryError(error) })
    } finally {
      if (reading === controller) reading = undefined
      write = false
      if (mounted) onChanged(observed)
    }
  }

  const importCommand = async (command: MrfAction) => {
    if (!mounted || !enabled || reading || write) throw new RecoveryError("busy")
    const target = { nodeId: command.nodeId, responsibilityId: command.request.responsibilityId, host: command.nodeId }
    const entry: Attempt = {
      localId: randomUUID(),
      target,
      command,
      imported: true,
      receipt: "unknown",
      observation: "unread",
    }
    publish(entry)
    await reconcile(entry)
  }

  const release = (entry: Attempt) => {
    const candidate = attempts.find((a) => a.localId === entry.localId)
    if (
      candidate &&
      !reading &&
      !write &&
      !candidate.command.expectedRevision &&
      candidate.command.request.action !== "acceptUnverifiedRisk" &&
      candidate.latest &&
      candidate.receipt === "unknown" &&
      !candidate.readError
    )
      publish({ ...candidate, released: true })
  }
  return {
    submit,
    reconcile,
    importCommand,
    release,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => attempts,
    start() {
      mounted = true
      const visibility = () => {
        if (document.hidden) reading?.abort()
      }
      const leaving = (event: BeforeUnloadEvent) => {
        if (attempts.some(blocksAction)) {
          event.preventDefault()
          event.returnValue = true
        }
      }
      document.addEventListener("visibilitychange", visibility)
      window.addEventListener("beforeunload", leaving)
      return () => {
        mounted = false
        reading?.abort()
        document.removeEventListener("visibilitychange", visibility)
        window.removeEventListener("beforeunload", leaving)
      }
    },
  }
}

export function useRecoveryActions(client: RecoveryClient, enabled: boolean) {
  const store = useMemo(() => createRecoveryActions(client, enabled), [client, enabled])
  const attempts = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
  useEffect(() => store.start(), [store])
  return { ...store, attempts }
}

export type RecoveryActions = ReturnType<typeof useRecoveryActions>
export type { RecoveryTarget }
