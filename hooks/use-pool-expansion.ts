"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { usePoolOperations } from "@/hooks/use-pool-operations"
import { createExpansionDraft, expansionPayload, type ExpansionDraft } from "@/lib/expansion-draft"
import { useMessage } from "@/lib/feedback/message"
import {
  expansionConfig,
  expansionResult,
  isExpansion,
  readyToApply,
  sameMaintenance,
  sameTopology,
  sameVolumes,
} from "@/lib/pool-expansion"
import type {
  PoolConfigCheckReport,
  PoolHotReloadOutcome,
  PoolMaintenanceStatus,
  PoolPreflightReport,
  PoolsOverview,
} from "@/lib/pool-operations"

type Phase =
  | { step: "configure" | "offline"; report?: PoolConfigCheckReport }
  | { step: "preflight" | "confirm"; report: PoolConfigCheckReport; preflight: PoolPreflightReport }
  | { step: "result"; outcome: PoolHotReloadOutcome }
type Action = "check" | "enter" | "preflight" | "apply" | "abort" | "retry"

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function usePoolExpansion() {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:Decommission" }])
  const canManage = canAction("admin:Decommission")
  const {
    getMaintenanceStatus,
    getPoolsOverview,
    enterMaintenanceMode,
    checkPoolConfig,
    preflightPoolReload,
    exitMaintenanceMode,
  } = usePoolOperations()
  const [overview, setOverview] = useState<PoolsOverview | null>(null)
  const [status, setStatus] = useState<PoolMaintenanceStatus | null>(null)
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Action | "refresh" | null>("refresh")
  const [phase, setPhase] = useState<Phase>({ step: "configure" })
  const [edited, setEdited] = useState<{ base: PoolMaintenanceStatus; draft: ExpansionDraft } | null>(null)
  const revision = useRef(0)
  const running = useRef(false)

  const load = useCallback(
    async (request: number) => {
      const [state, pools] = await Promise.allSettled([getMaintenanceStatus(), getPoolsOverview()])
      if (revision.current !== request) return
      if (state.status === "fulfilled") {
        setStatus(state.value)
        setStatusError(null)
      } else {
        setStatusError(errorText(state.reason))
      }
      if (pools.status === "fulfilled") {
        setOverview(pools.value)
        setOverviewError(null)
      } else {
        setOverviewError(errorText(pools.reason))
      }
      return state.status === "fulfilled" ? state.value : null
    },
    [getMaintenanceStatus, getPoolsOverview],
  )

  const refresh = useCallback(async () => {
    if (running.current) return
    const request = ++revision.current
    setBusy("refresh")
    setActionError(null)
    // Inline preflights belong to a specific draft and are not stored in the server status.
    const fresh = await load(request)
    if (request !== revision.current) return
    setPhase((current) => ({ step: current.step === "offline" && !fresh?.active ? "offline" : "configure" }))
    setBusy(null)
  }, [load])

  const invalidate = useCallback(() => {
    revision.current++
  }, [])

  useEffect(() => {
    void refresh()
    return invalidate
  }, [refresh, invalidate])

  const outcome = phase.step === "result" ? phase.outcome : null
  const preflight = "preflight" in phase ? phase.preflight : null
  // Failed preflights may describe a different on-disk target. Keep the operator's checked target for retries.
  const checked = phase.step === "result" ? null : (phase.report ?? null)
  const report = preflight?.configCheck ?? checked
  const pending = !!status?.pendingCommit || (!!outcome && expansionResult(outcome) === "pending")
  const step = pending ? "pending" : phase.step === "configure" && !status?.active ? "enter" : phase.step
  const conflicting =
    !!status &&
    ((status.active && status.mode !== "expand") ||
      (!!status.pendingCommit?.mode && status.pendingCommit.mode !== "expand"))
  const disabled = !!busy || !status || !!statusError || !canManage || conflicting
  const draft =
    status && (edited && sameTopology(edited.base, status) ? edited.draft : createExpansionDraft(status.activeVolumes))
  const payload = draft && status ? expansionPayload(draft, status.activeVolumes) : null
  const configuring = step === "configure" || step === "offline"
  const active = !disabled && !pending && !outcome && !!status?.active
  const allowed = {
    enter: !disabled && step === "enter",
    check: !disabled && configuring && !!payload,
    preflight: active && !!payload && (step === "preflight" || (step === "configure" && isExpansion(report))),
    apply: active && !!payload && phase.step === "confirm" && readyToApply(phase.preflight),
    abort: active,
    retry: !disabled && !!status?.active && pending,
  }

  function confirmed(action: "apply" | "abort") {
    const at = revision.current
    return async () => {
      if (at === revision.current) await run(action)
    }
  }

  function edit(next: ExpansionDraft) {
    if (!status || disabled || (!configuring && step !== "preflight")) return
    invalidate()
    setEdited({ base: status, draft: next })
    setPhase({ step: step === "offline" ? "offline" : "configure" })
    setActionError(null)
  }

  async function run(action: Action, reason?: string) {
    if (!allowed[action] || running.current || !status) return
    const request = ++revision.current
    running.current = true
    setBusy(action)
    setActionError(null)
    try {
      if (!(await checkAction("admin:Decommission"))) throw new Error(t("Access Denied"))
      if (revision.current !== request) return
      if (action === "enter") {
        const locked = await enterMaintenanceMode({ mode: "expand", reason: reason?.trim() || undefined })
        if (revision.current !== request) return
        setStatus(locked)
        if (!locked.active || locked.mode !== "expand" || locked.pendingCommit || !sameTopology(status, locked)) {
          throw new Error(t("Cluster state changed. Review the configuration again."))
        }
        return
      }
      if (action === "check") {
        if (!payload || !configuring) return
        setPhase({ step })
        const result = await checkPoolConfig(payload)
        if (request === revision.current) setPhase({ step, report: result })
        return
      }
      if (action === "preflight") {
        if (!payload || !checked) return
        const result = await preflightPoolReload(payload)
        if (request !== revision.current) return
        if (!result.maintenanceActive) {
          setPhase({ step: "configure" })
          setActionError(result.errors[0] || t("Cluster state changed. Review the configuration again."))
          await load(request)
          return
        }
        if (
          draft?.mode === "file" &&
          result.configCheck.valid &&
          !sameVolumes(result.configCheck.candidateVolumes, checked.candidateVolumes)
        ) {
          setPhase({ step: "configure" })
          throw new Error(t("Cluster state changed. Review the configuration again."))
        }
        setPhase({ step: "preflight", report: checked, preflight: result })
        return
      }

      // Exit also resumes a pending commit. Check the session again before any exit,
      // including aborts, so a delayed confirmation cannot resume a different target.
      const current = await getMaintenanceStatus()
      if (revision.current !== request) return
      setStatus(current)
      if (!sameMaintenance(status, current) || (action === "retry") !== !!current.pendingCommit) {
        throw new Error(t("Cluster state changed. Review the configuration again."))
      }
      // File mode has no inline target. Compare parsed volumes, since node-local
      // startup files can legitimately differ in other settings.
      if (action === "apply" && draft?.mode === "file") {
        const candidate = await checkPoolConfig({ mode: "expand" })
        if (request !== revision.current) return
        if (
          !isExpansion(candidate) ||
          !candidate.candidateVolumes.length ||
          !sameVolumes(candidate.candidateVolumes, checked?.candidateVolumes ?? [])
        ) {
          throw new Error(t("Cluster state changed. Review the configuration again."))
        }
      }
      const result = await exitMaintenanceMode(
        action === "retry" ? { apply: true } : action === "abort" ? { apply: false } : { ...payload, apply: true },
      )
      if (request !== revision.current) return
      setPhase({ step: "result", outcome: result })
      setEdited(null)
      const fresh = await load(request)
      if (request !== revision.current) return
      const kind = expansionResult(result)
      if (fresh?.pendingCommit || kind === "pending") {
        message.warning(t("Pending Topology Commit Requires Peer Convergence"))
      } else if (kind === "complete") {
        message.success(result.message || t("Expansion complete"))
      } else if (kind === "unchanged") {
        message.info(t("Maintenance Mode Exited (No Topology Changes)"))
      }
    } catch (error) {
      if (request !== revision.current) return
      const detail = errorText(error)
      setActionError(detail)
      message.error(detail)
      if (action !== "check" && action !== "preflight") {
        setPhase({ step: "configure" })
        await load(request)
      }
    } finally {
      running.current = false
      if (revision.current === request) setBusy(null)
    }
  }

  return {
    overview,
    status,
    overviewError,
    statusError,
    actionError,
    busy,
    step,
    draft,
    payload,
    outcome,
    preflight,
    report,
    pending,
    conflicting,
    disabled,
    canManage,
    allowed,
    exportConfig: configuring && status && !statusError ? expansionConfig(report, status.activeVolumes) : null,
    refresh,
    edit,
    run,
    confirmed,
    planOffline: () => {
      if (!allowed.enter) return
      setActionError(null)
      setPhase({ step: "offline" })
    },
    review: () => {
      if (phase.step === "preflight" && active && readyToApply(phase.preflight)) setPhase({ ...phase, step: "confirm" })
    },
    back: () => {
      if (phase.step === "confirm" && active) setPhase({ ...phase, step: "preflight" })
      if (step === "offline" && !busy) {
        setPhase({ step: "configure" })
        setActionError(null)
      }
    },
  }
}

export type PoolExpansion = ReturnType<typeof usePoolExpansion>
