"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { ExpansionEditor } from "@/components/pools/expansion-editor"
import { createExpansionDraft, expansionPayload, type ExpansionDraft } from "@/lib/expansion-draft"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { usePermissions } from "@/hooks/use-permissions"
import { canStartPoolMovement, expandsPools, type FileExpansion, type PoolReload } from "@/lib/admin-pool-expansion"
import type { CheckPoolConfigResponse, ListPoolsResponse } from "@/lib/admin-v5-contract"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"

type Action = "enter" | "check" | "preflight" | "apply" | "exit" | "status" | "retry"

export function FileExpansionPanel({
  page,
  client,
  refresh,
  close,
}: {
  page: ListPoolsResponse
  client: FileExpansion
  refresh: () => void
  close: () => void
}) {
  const { t } = useTranslation()
  const { checkAction } = usePermissions()
  const dialog = useDialog()
  const message = useMessage()
  const [reason, setReason] = useState("")
  const [report, setReport] = useState<CheckPoolConfigResponse>()
  const [operation, setOperation] = useState<PoolReload>()
  const [mustRefresh, setMustRefresh] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const request = useRef<AbortController | null>(null)
  const revision = useRef(0)
  const window = page.maintenance!
  const pending = window.pendingCommit || !!operation
  const activeVolumes = window.activeVolumes ?? []
  const [draft, setDraft] = useState<ExpansionDraft>(() => ({ ...createExpansionDraft(activeVolumes), mode: "file" }))
  const payload = expansionPayload(draft, activeVolumes)
  const volumes = payload?.volumes ?? payload?.volumesSpec?.split(/\s+/)
  useEffect(
    () => () => {
      revision.current++
      request.current?.abort()
    },
    [],
  )

  async function run(action: Action) {
    if (request.current) return
    revision.current++
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    setBusy(true)
    setError("")
    try {
      if (!(await checkAction("admin:Decommission"))) {
        setError(t("Access Denied"))
        return
      }
      signal.throwIfAborted()
      if (action === "enter" || action === "exit") {
        // A lost response can mean this window has already changed.
        setMustRefresh(true)
        if (action === "enter") await client.enter(page, reason, signal)
        else await client.exit(page, signal)
        if (!signal.aborted) refresh()
        return
      }
      if (action === "check" || action === "preflight") {
        setReport(undefined)
        const next =
          action === "check" ? await client.check(page, signal, volumes) : await client.preflight(page, report!, signal)
        if (!signal.aborted) setReport(next)
        return
      }
      const job =
        action === "apply"
          ? await client.prepare(page, report!, signal)
          : action === "status" && operation
            ? operation
            : await client.recover(page, signal)
      signal.throwIfAborted()
      setReport(undefined)
      setOperation(job)
      const state = action === "status" ? await job.status(signal) : await job.submit(signal)
      if (signal.aborted || state === "pending") return
      if (state === "succeeded") message.success(t("Expansion complete"))
      else message.error(t("Operation failed"))
      refresh()
    } catch (cause) {
      if (signal.aborted) return
      const status = cause && typeof cause === "object" && "status" in cause ? cause.status : undefined
      if (action !== "status") {
        setReport(undefined)
        if (status === 403 || status === 409) setOperation(undefined)
      }
      setError(
        status === 403
          ? t("Access Denied")
          : status === 409
            ? t("Configuration changed. Refresh and try again.")
            : t("Expansion could not be verified"),
      )
    } finally {
      request.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  function confirm(action: "apply" | "exit" | "retry") {
    const before = revision.current
    dialog.warning({
      title:
        action === "exit"
          ? t("Abort Maintenance Mode")
          : action === "retry"
            ? t("Retry Unacknowledged Peers")
            : t("Apply expansion"),
      content:
        action === "exit"
          ? t("Exit without applying the new topology. Check any configuration files you changed manually.")
          : action === "retry"
            ? t("Pending Topology Commit Requires Peer Convergence")
            : t(
                "Apply the checked topology to the cluster ({from} → {to} pools)? You cannot undo this change by aborting maintenance.",
                {
                  from: window.pools.length,
                  to: window.pools.length + (report?.changes?.length ?? 0),
                },
              ),
      positiveText: action === "exit" ? t("Abort & Unlock") : action === "retry" ? t("Retry") : t("Hot-Reload Now"),
      negativeText: t("Cancel"),
      onPositiveClick: () => {
        if (before === revision.current) return run(action)
      },
    })
  }

  return (
    <section aria-busy={busy} className="min-w-0 space-y-3 rounded-lg border p-4 text-sm">
      {!window.active && !mustRefresh && (
        <div className="space-y-2">
          <Label htmlFor="pool-file-reason">{t("Maintenance Reason")}</Label>
          <Input
            id="pool-file-reason"
            required
            disabled={busy}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <p className="text-muted-foreground">
            {t(
              "Finish any rebalance or decommission operation first. Maintenance ends automatically after a successful expansion.",
            )}
          </p>
        </div>
      )}
      {window.active && !pending && !mustRefresh && (
        <ExpansionEditor
          status={{ activeVolumes }}
          disabled={busy}
          draft={draft}
          onChange={(next) => {
            revision.current++
            setReport(undefined)
            setError("")
            setDraft(next)
          }}
        />
      )}
      {report && (
        <div className="space-y-2">
          <p>
            {report.planId
              ? t("Preflight check passed")
              : expandsPools(report)
                ? t("Configuration check passed")
                : t("Preflight Verification Blocked Hot-Reload")}
          </p>
          {report.candidateVolumes?.length ? (
            <pre className="max-h-56 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
              {report.candidateVolumes.join("\n")}
            </pre>
          ) : null}
          {[...report.issues, ...(report.warnings ?? []), ...(report.changes ?? [])].map((item, index) => (
            <p key={index} className="wrap-anywhere">
              {item.field} · {item.message || item.reason}
            </p>
          ))}
        </div>
      )}
      {pending && (
        <p role="status">
          {window.pendingCommit ? t("Pending Topology Commit Requires Peer Convergence") : t("Awaiting sync")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2 [&_button]:h-auto [&_button]:whitespace-normal max-sm:[&_button]:min-h-11">
        {mustRefresh ? (
          <Button variant="outline" disabled={busy} onClick={refresh}>
            {t("Refresh Status")}
          </Button>
        ) : !window.active ? (
          <>
            <Button disabled={busy || !reason.trim() || !canStartPoolMovement(page)} onClick={() => void run("enter")}>
              {t("Enter Maintenance Mode")}
            </Button>
            <Button variant="outline" disabled={busy} onClick={close}>
              {t("Cancel")}
            </Button>
          </>
        ) : pending ? (
          <>
            {(operation || window.operation) && (
              <Button variant="outline" disabled={busy} onClick={() => void run("status")}>
                {t("Refresh Status")}
              </Button>
            )}
            {window.pendingCommit && window.operation && window.planId && window.planEtag && (
              <Button disabled={busy} onClick={() => confirm("retry")}>
                {t("Retry Unacknowledged Peers")}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button
              variant={report ? "outline" : "default"}
              disabled={busy || !payload}
              onClick={() => void run("check")}
            >
              {t("Check Configuration")}
            </Button>
            {expandsPools(report) &&
              (report?.planId ? (
                <Button disabled={busy || !canStartPoolMovement(page)} onClick={() => confirm("apply")}>
                  {t("Apply expansion")}
                </Button>
              ) : (
                <Button disabled={busy} onClick={() => void run("preflight")}>
                  {t("Run Preflight Check")}
                </Button>
              ))}
            <Button variant="outline" disabled={busy} onClick={() => confirm("exit")}>
              {t("Abort Maintenance Mode")}
            </Button>
          </>
        )}
      </div>
    </section>
  )
}
