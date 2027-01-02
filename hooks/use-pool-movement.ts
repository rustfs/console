import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { usePermissions } from "@/hooks/use-permissions"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { canStartPoolMovement } from "@/lib/admin-pool-expansion"
import { retirementAction } from "@/lib/admin-pool-movement"
import type { PoolReads } from "@/lib/admin-pools"
import type { GetRebalanceResponse, ListPoolsResponse } from "@/lib/admin-v5-contract"

interface Options {
  reads: PoolReads
  mode: "expand" | "rebalance" | "decommission"
  page?: ListPoolsResponse
  run?: GetRebalanceResponse
  follow: (name: string) => void
  refresh: () => void
}
type Command = { label: string; confirm: () => void }

export function usePoolMovement({ reads, mode, page, run, follow, refresh }: Options) {
  const { t } = useTranslation()
  const dialog = useDialog()
  const message = useMessage()
  const { checkAction } = usePermissions()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const lifetime = useRef<AbortController | null>(null)
  const submitting = useRef(false)
  // A confirmation must not outlive the selected snapshot, session or run.
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [page, reads, run?.operation, run?.state])

  function command(
    label: string,
    content: string,
    submit: (signal: AbortSignal) => Promise<string | void>,
    success: string,
    destructive = false,
  ): Command {
    return {
      label,
      confirm() {
        const signal = lifetime.current?.signal
        if (!signal || signal.aborted || submitting.current || error) return
        let sent = false
        const show = destructive ? dialog.error : dialog.warning
        show({
          title: label,
          content,
          positiveText: label,
          negativeText: t("Close"),
          onPositiveClick: async () => {
            if (sent || signal.aborted || submitting.current) return
            sent = true
            submitting.current = true
            setBusy(true)
            try {
              const allowed = await checkAction(mode === "rebalance" ? "admin:Rebalance" : "admin:Decommission")
              if (signal.aborted) return
              if (!allowed) {
                setError(t("Access Denied"))
                return
              }
              const name = await submit(signal)
              if (signal.aborted) return
              message.success(success)
              if (name) follow(name)
              else refresh()
            } catch (cause) {
              if (signal.aborted) return
              const status = (cause as { status?: number })?.status
              setError(
                status === 403
                  ? t("Access Denied")
                  : status === 409
                    ? t("Cluster state changed. Review the configuration again.")
                    : t("Unconfirmed"),
              )
            } finally {
              submitting.current = false
              if (!signal.aborted) setBusy(false)
            }
          },
        })
      },
    }
  }

  function retirement(pool: string) {
    const changes = reads.decommissionControls
    if (!page || !changes) return
    const action = retirementAction(page, pool)
    if (!action) return
    const target = t("Selected Pool") + ": " + pool
    const submit = (signal: AbortSignal) => changes.submit(action, page, pool, signal)
    if (action === "create")
      return command(
        t("Start Decommission"),
        t("This action retires the selected pool and should be used only after verifying rebalance has completed.") +
          " " +
          target,
        submit,
        t("Pool decommission started"),
      )
    if (action === "cancel") return command(t("Cancel"), target, submit, t("Pool decommission cancel requested"))
    return command(t("Clear Decommission"), target, submit, t("Decommission cleared"), true)
  }

  function rebalance() {
    const changes = reads.rebalanceControls
    if (!changes || !run || run.pendingTerminalReload) return
    if (run.state === "RUNNING" && run.operation) {
      const name = run.operation
      return command(
        t("Stop rebalance"),
        t("Are you sure you want to stop the current rebalance operation?") + " " + name,
        async (signal) => {
          await changes.cancel(run, signal)
          return name
        },
        t("Rebalance stop requested"),
      )
    }
    if (["RUNNING", "STOPPING", "UNKNOWN"].includes(run.state)) return
    if (
      page &&
      (page.maintenance?.active ||
        page.maintenance?.pendingCommit ||
        !canStartPoolMovement(page) ||
        (page.pools.length < 2 && !page.nextPageToken))
    )
      return
    return command(t("Start Rebalance"), t("Rebalance"), changes.start, t("Rebalance started"))
  }
  return { retirement, rebalance, busy, error, clearError: () => setError("") }
}
