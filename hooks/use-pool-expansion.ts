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
  | { step: "configure"; report?: PoolConfigCheckReport }
  | { step: "preflight" | "confirm"; preflight: PoolPreflightReport }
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
  const [draft, setDraft] = useState<ExpansionDraft | null>(null)
  const revision = useRef(0)
  const running = useRef(false)

  const load = useCallback(
    async (request: number) => {
      const [state, pools] = await Promise.allSettled([getMaintenanceStatus(), getPoolsOverview()])
      if (revision.current !== request) return
      if (state.status === "fulfilled") {
        setStatus(state.value)
        setStatusError(null)
        setDraft((current) => current ?? createExpansionDraft(state.value.activeVolumes))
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
    setPhase({ step: "configure" })
    await load(request)
    if (request === revision.current) setBusy(null)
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
  const report = phase.step === "configure" ? (phase.report ?? null) : (preflight?.configCheck ?? null)
  const pending = !!status?.pendingCommit || (!!outcome && expansionResult(outcome) === "pending")
  const conflicting =
    !!status &&
    ((status.active && status.mode !== "expand") ||
      (!!status.pendingCommit?.mode && status.pendingCommit.mode !== "expand"))
  const disabled = !!busy || !status || !!statusError || !canManage || conflicting
  const payload = draft && status ? expansionPayload(draft, status.activeVolumes) : null
  const editable = !pending && !outcome && !disabled
  const canCheck = editable && !!payload && phase.step === "configure"
  const canPreflight = editable && !!payload && (phase.step === "preflight" || (canCheck && isExpansion(report)))
  const canApply =
    editable && !!payload && !!status?.active && phase.step === "confirm" && readyToApply(phase.preflight)
  const canAbort = editable && !!status?.active
  const canRetry = !disabled && !!status?.active && pending
  const allowed = {
    check: canCheck,
    enter: canPreflight && !status?.active,
    preflight: canPreflight && !!status?.active,
    apply: canApply,
    abort: canAbort,
    retry: canRetry,
  }

  function confirmed(action: "apply" | "abort") {
    const at = revision.current
    return async () => {
      if (at === revision.current) await run(action)
    }
  }

  function edit(next: ExpansionDraft) {
    if (!editable) return
    invalidate()
    setDraft(next)
    setPhase({ step: "configure" })
    setActionError(null)
  }

  async function run(action: Action, reason?: string) {
    if (!allowed[action] || running.current || !status || !draft) return
    const request = ++revision.current
    running.current = true
    setBusy(action)
    setActionError(null)
    let mutation = false
    try {
      if (!(await checkAction("admin:Decommission"))) throw new Error(t("Access Denied"))
      if (revision.current !== request) return
      if (action === "check" && payload) {
        setPhase({ step: "configure" })
        const checked = await checkPoolConfig(payload)
        if (request === revision.current) setPhase({ step: "configure", report: checked })
        return
      }
      if ((action === "enter" || action === "preflight") && payload) {
        if (action === "enter") {
          mutation = true
          const locked = await enterMaintenanceMode({ mode: "expand", reason: reason?.trim() || undefined })
          if (revision.current !== request) return
          setStatus(locked)
          if (!locked.active || locked.mode !== "expand" || locked.pendingCommit || !sameTopology(status, locked)) {
            throw new Error(t("Cluster state changed. Review the configuration again."))
          }
        }
        const result = await preflightPoolReload(payload)
        if (request !== revision.current) return
        if (!result.maintenanceActive) {
          setPhase({ step: "configure" })
          setActionError(result.errors[0] || t("Cluster state changed. Review the configuration again."))
          await load(request)
          return
        }
        setPhase({ step: "preflight", preflight: result })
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
      if (action === "apply" && draft.mode === "file") {
        const candidate = await checkPoolConfig({ mode: "expand" })
        if (request !== revision.current) return
        if (
          !isExpansion(candidate) ||
          !candidate.candidateVolumes.length ||
          !sameVolumes(candidate.candidateVolumes, report?.candidateVolumes ?? [])
        ) {
          throw new Error(t("Cluster state changed. Review the configuration again."))
        }
      }
      mutation = true
      const result = await exitMaintenanceMode(
        action === "retry" ? { apply: true } : action === "abort" ? { apply: false } : { ...payload, apply: true },
      )
      if (request !== revision.current) return
      setPhase({ step: "result", outcome: result })
      setDraft(createExpansionDraft(result.activeVolumes))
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
      setPhase({ step: "configure" })
      if (mutation || ["apply", "retry", "abort"].includes(action)) await load(request)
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
    phase,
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
    exportConfig: allowed.enter && status ? expansionConfig(report, status.activeVolumes) : null,
    refresh,
    edit,
    run,
    confirmed,
    review: () => {
      if (phase.step === "preflight" && editable && readyToApply(phase.preflight))
        setPhase({ ...phase, step: "confirm" })
    },
    back: () => {
      if (phase.step === "confirm" && editable) setPhase({ ...phase, step: "preflight" })
    },
  }
}

export type PoolExpansion = ReturnType<typeof usePoolExpansion>
