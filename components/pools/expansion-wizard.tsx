"use client"

import { useState } from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import {
  RiAlertLine,
  RiArrowRightLine,
  RiCheckLine,
  RiCheckboxCircleLine,
  RiCodeSSlashLine,
  RiLockLine,
  RiRefreshLine,
} from "@remixicon/react"
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  DialogClose,
} from "@/components/dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { Card, CardContent, CardFooter } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { ConfigExport } from "@/components/pools/expansion-guide"
import { ExpansionEditor } from "@/components/pools/expansion-editor"
import { ExpansionReport } from "@/components/pools/expansion-report"
import { ExpansionTopology } from "@/components/pools/expansion-topology"
import type { PoolExpansion } from "@/hooks/use-pool-expansion"
import { useDialog } from "@/lib/feedback/dialog"
import { isExpansion, readyToApply, expansionResult } from "@/lib/pool-expansion"
import { hasJoiningNodes } from "@/lib/expansion-topology"
import { formatDateTime } from "@/lib/functions"
import { cn } from "@/lib/utils"

function Steps({ wizard: w }: { wizard: PoolExpansion }) {
  const { t } = useTranslation()
  if (w.step === "offline") return null
  const labels = {
    enter: t("Maintenance"),
    configure: t("Configure pools"),
    preflight: t("Preflight"),
    confirm: t("Review"),
    result: t("Result"),
  }
  const current =
    w.step === "pending" ? "result" : w.step === "configure" && isExpansion(w.report) ? "preflight" : w.step
  const active = Object.keys(labels).indexOf(current)
  const complete = w.outcome && !w.pending && expansionResult(w.outcome) === "complete"
  return (
    <ol aria-label={t("Online expansion")} className="flex min-w-0 items-start lg:items-center">
      {Object.values(labels).map((name, i, steps) => {
        const done = complete || (i < active && (!w.outcome || w.pending))
        return (
          <li
            key={i}
            aria-current={i === active ? "step" : undefined}
            className={cn(
              "relative flex min-w-0 flex-1 flex-col items-center gap-2 text-center text-xs font-medium text-muted-foreground lg:flex-row lg:text-sm lg:last:flex-none",
              i === active && "text-link",
            )}
          >
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border border-input bg-background",
                done ? "border-link text-link" : i === active && "border-primary bg-primary text-primary-foreground",
              )}
            >
              {done ? <RiCheckLine aria-hidden className="size-4" /> : i + 1}
            </span>
            <span className="wrap-anywhere">{name}</span>
            {i < steps.length - 1 && (
              <span
                aria-hidden
                className={cn(
                  "absolute start-[calc(50%+1rem)] top-3 h-px w-[calc(100%-2rem)] bg-border lg:static lg:mx-3 lg:flex-1",
                  done && "bg-primary/60",
                )}
              />
            )}
          </li>
        )
      })}
    </ol>
  )
}

function EnterMaintenance({ wizard: w }: { wizard: PoolExpansion }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState("")
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger disabled={!w.allowed.enter} render={<Button />}>
        {w.busy === "enter" ? <Spinner /> : null}
        {t("Enter Maintenance Mode")}
        <RiArrowRightLine aria-hidden />
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Enter Maintenance Mode")}</DialogTitle>
          <DialogDescription>
            {t(
              "Finish any rebalance or decommission operation first. Maintenance ends automatically after a successful expansion.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="space-y-2">
            <Label htmlFor="expansion-reason">{t("Maintenance Reason (Optional)")}</Label>
            <Input
              id="expansion-reason"
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("e.g. Expand cluster with pool node{5...8}", { skipInterpolation: true })}
            />
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose data-slot="button" render={<Button variant="outline" />}>
            {t("Cancel")}
          </DialogClose>
          <Button
            className="h-auto max-w-full py-2 whitespace-normal wrap-anywhere"
            disabled={!w.allowed.enter}
            onClick={() => {
              setOpen(false)
              void w.run("enter", reason)
            }}
          >
            {t("Enter Maintenance Mode")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Review({ wizard: w }: { wizard: PoolExpansion }) {
  const { t } = useTranslation()
  const report = w.report
  return (
    <>
      <h2 className="text-base font-semibold">{t("Review expansion")}</h2>
      <div className="flex items-center gap-2 bg-success/10 p-3 text-sm text-success">
        <RiCheckboxCircleLine aria-hidden className="size-4" />
        {t("Preflight check passed")}
      </div>
      <dl className="divide-y text-sm">
        {[
          [t("Retained Pools"), report?.diff?.retainedPools.length],
          [t("Added Pools"), report?.diff?.addedPools.length],
          [t("Topology Generation"), w.status?.topologyGeneration],
          [t("Last Verified"), formatDateTime(w.preflight?.checkedAt)],
          [t("Maintenance Reason"), w.status?.reason],
        ].map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-end wrap-anywhere">{value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t("Target RUSTFS_VOLUMES")}</h3>
        <pre className="max-h-48 overflow-auto bg-muted p-3 whitespace-pre-wrap wrap-anywhere">
          {report?.candidateVolumes.join("\n")}
        </pre>
      </div>
      <p className="bg-warning/10 p-3 text-sm text-warning">
        {t(
          "Writes may pause during cutover and return 503 if nodes do not confirm the change. Existing objects will not move automatically.",
        )}
      </p>
    </>
  )
}

function Result({ wizard: w }: { wizard: PoolExpansion }) {
  const { t } = useTranslation()
  const { outcome, status } = w
  const pending = status?.pendingCommit
  if (w.pending) {
    const peers =
      pending?.unacknowledgedPeers ?? outcome?.peerResults.filter((p) => !p.success).map((p) => p.endpoint) ?? []
    return (
      <>
        <Alert variant="destructive">
          <RiAlertLine aria-hidden />
          <AlertTitle>{t("Pending Topology Commit Requires Peer Convergence")}</AlertTitle>
          <AlertDescription>
            {t(
              "Writes may return 503. Restore connectivity to the affected nodes, then retry synchronization without resubmitting the expansion.",
            )}
          </AlertDescription>
        </Alert>
        <div className="space-y-2 text-sm wrap-anywhere">
          <p>
            {t("Topology Generation")}: {pending?.targetGeneration ?? outcome?.newGeneration ?? "—"}
          </p>
          <h3 className="font-medium">{t("Unacknowledged peers")}</h3>
          {peers.map((host) => (
            <p key={host}>
              <code>{host}</code> {outcome?.peerResults.find((peer) => peer.endpoint === host)?.error}
            </p>
          ))}
          {outcome?.message && <p className="text-muted-foreground">{outcome.message}</p>}
        </div>
      </>
    )
  }
  if (!outcome) return null
  const kind = expansionResult(outcome)
  const success = kind === "complete"
  return (
    <>
      <div className="space-y-2 text-center">
        {success && <RiCheckboxCircleLine aria-hidden className="mx-auto size-10 text-success" />}
        <h2 className="text-lg font-semibold">
          {success
            ? t("Expansion complete")
            : kind === "aborted"
              ? t("Maintenance Mode Aborted")
              : kind === "unchanged"
                ? t("Maintenance Mode Exited (No Topology Changes)")
                : t("Expansion could not be verified")}
        </h2>
        {success && (
          <p role="status" className="text-sm">
            {t("Maintenance mode ended automatically.")}
          </p>
        )}
        {outcome.message && <p className="text-sm wrap-anywhere text-muted-foreground">{outcome.message}</p>}
      </div>
      <dl className="space-y-3 text-sm">
        <div className="flex justify-between">
          <dt>{t("Pool Count")}</dt>
          <dd>
            {outcome.previousPoolCount} → {outcome.newPoolCount}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt>{t("Topology Generation")}</dt>
          <dd>
            {outcome.previousGeneration} → {outcome.newGeneration}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt>{t("Process PID")}</dt>
          <dd>{outcome.processPid}</dd>
        </div>
        {success && outcome.configPersistedVerified && (
          <div className="text-success">{t("Startup configuration verified")}</div>
        )}
      </dl>
      {success && (
        <p className="bg-muted p-3 text-sm">
          {t("Existing objects stay in place. Start a separate rebalance if you want to redistribute them.")}
        </p>
      )}
    </>
  )
}

function Actions({ wizard: w, canRebalance }: { wizard: PoolExpansion; canRebalance: boolean }) {
  const { t } = useTranslation()
  const dialog = useDialog()
  const { allowed, preflight, report, status, busy } = w
  const checked = isExpansion(report)
  const spec = report?.candidateVolumes.join("\n") || w.payload?.volumes?.join("\n") || w.payload?.volumesSpec
  const action = w.step
  return (
    <CardFooter className="mt-auto min-w-0 flex-wrap justify-between gap-2 px-4 py-3 xl:px-6 [&_button]:h-auto [&_button]:max-w-full [&_button]:py-2 [&_button]:whitespace-normal [&_button]:wrap-anywhere max-sm:[&_button]:min-h-11">
      {status?.active && !w.pending && !w.outcome ? (
        <Button
          variant="link"
          className="px-0 text-destructive"
          disabled={!allowed.abort}
          onClick={() =>
            dialog.warning({
              title: t("Abort Maintenance Mode"),
              content: t("Exit without applying the new topology. Check any configuration files you changed manually."),
              positiveText: t("Abort & Unlock"),
              negativeText: t("Cancel"),
              onPositiveClick: w.confirmed("abort"),
            })
          }
        >
          {busy === "abort" && <Spinner />}
          {t("Abort Maintenance Mode")}
        </Button>
      ) : action === "offline" ? (
        <Button variant="outline" disabled={!!busy} onClick={w.back}>
          {t("Back")}
        </Button>
      ) : null}
      <div className="ms-auto flex min-w-0 max-w-full flex-wrap justify-end gap-2">
        {action === "enter" && <EnterMaintenance wizard={w} />}
        {(action === "configure" || action === "offline") && spec && !w.exportConfig && (
          <Dialog>
            <DialogTrigger render={<Button variant="link" className="px-0 text-link" />}>
              <RiCodeSSlashLine aria-hidden />
              {t("View configuration")}
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("Target RUSTFS_VOLUMES")}</DialogTitle>
              </DialogHeader>
              <DialogBody>
                <pre className="text-xs whitespace-pre-wrap wrap-anywhere">{spec}</pre>
              </DialogBody>
              <DialogFooter>
                <DialogClose data-slot="button" render={<Button variant="outline" />}>
                  {t("Close")}
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
        {(action === "configure" || action === "offline") && (
          <>
            <Button
              variant={checked && action === "configure" ? "outline" : "default"}
              disabled={!allowed.check}
              onClick={() => void w.run("check")}
            >
              {busy === "check" && <Spinner />}
              {t("Check Configuration")}
            </Button>
            {checked && action === "configure" && (
              <Button disabled={!allowed.preflight} onClick={() => void w.run("preflight")}>
                {busy === "preflight" && <Spinner />}
                {t("Run Preflight Check")}
              </Button>
            )}
          </>
        )}
        {action === "preflight" && preflight && w.draft && (
          <>
            <Button variant="outline" disabled={w.disabled} onClick={() => w.draft && w.edit(w.draft)}>
              {t("Edit configuration")}
            </Button>
            {readyToApply(preflight) ? (
              <Button disabled={w.disabled} onClick={w.review}>
                {t("Review expansion")}
                <RiArrowRightLine aria-hidden />
              </Button>
            ) : (
              <Button disabled={!allowed.preflight} onClick={() => void w.run("preflight")}>
                {busy === "preflight" ? <Spinner /> : <RiRefreshLine aria-hidden />}
                {t("Run Preflight Check")}
              </Button>
            )}
          </>
        )}
        {action === "confirm" && (
          <>
            <Button variant="outline" disabled={w.disabled} onClick={w.back}>
              {t("Back")}
            </Button>
            <Button
              disabled={!allowed.apply}
              onClick={() =>
                dialog.warning({
                  title: t("Apply expansion"),
                  content: t(
                    "Apply the checked topology to the cluster ({from} → {to} pools)? You cannot undo this change by aborting maintenance.",
                    { from: status?.activePoolCount ?? "—", to: report?.diff?.targetPools.length ?? "—" },
                  ),
                  positiveText: t("Hot-Reload Now"),
                  negativeText: t("Cancel"),
                  onPositiveClick: w.confirmed("apply"),
                })
              }
            >
              {busy === "apply" && <Spinner />}
              {t("Apply expansion")}
            </Button>
          </>
        )}
        {action === "pending" && (
          <Button disabled={!allowed.retry} onClick={() => void w.run("retry")}>
            {busy === "retry" ? <Spinner /> : <RiRefreshLine aria-hidden />}
            {t("Retry Unacknowledged Peers")}
          </Button>
        )}
        {action === "result" && (
          <>
            <Button disabled={!!busy} variant="outline" onClick={() => void w.refresh()}>
              {t("Back")}
            </Button>
            {canRebalance && w.outcome && expansionResult(w.outcome) === "complete" && (
              <Link className={buttonVariants()} href="/rebalance">
                {t("Rebalance")}
                <RiArrowRightLine aria-hidden />
              </Link>
            )}
          </>
        )}
      </div>
    </CardFooter>
  )
}

export function ExpansionWizard({ wizard: w, canRebalance }: { wizard: PoolExpansion; canRebalance: boolean }) {
  const { t } = useTranslation()
  const { status, step, draft } = w
  return (
    <>
      <Steps wizard={w} />
      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.36fr)_minmax(0,1fr)]">
        <Card className="min-w-0 gap-4 pt-4 pb-0 text-xs ring-0 xl:pt-6">
          <CardContent className="flex min-w-0 grow flex-col gap-4 px-4 xl:px-6">
            {w.statusError && (
              <Alert variant="destructive">
                <RiAlertLine aria-hidden />
                <AlertTitle>{t("Maintenance Status Unavailable")}</AlertTitle>
                <AlertDescription>{w.statusError}</AlertDescription>
              </Alert>
            )}
            {w.actionError && (
              <Alert variant="destructive">
                <RiAlertLine aria-hidden />
                <AlertTitle>{t("Operation failed")}</AlertTitle>
                <AlertDescription className="wrap-anywhere">{w.actionError}</AlertDescription>
              </Alert>
            )}
            {status?.lastError && (
              <Alert variant="destructive">
                <AlertTitle>{t("Last Maintenance Error")}</AlertTitle>
                <AlertDescription className="wrap-anywhere">{status.lastError}</AlertDescription>
              </Alert>
            )}
            {status && !w.canManage && (
              <Alert>
                <RiLockLine aria-hidden />
                <AlertTitle>{t("Read-Only View")}</AlertTitle>
                <AlertDescription>
                  {t(
                    "admin:Decommission permission is required to enter maintenance mode, validate candidate configurations, or apply live pool hot-reloads.",
                  )}
                </AlertDescription>
              </Alert>
            )}
            {w.conflicting ? (
              <Alert>
                <RiLockLine aria-hidden />
                <AlertTitle>{t("Another Maintenance Mode Is Active")}</AlertTitle>
                <AlertDescription>{status?.reason}</AlertDescription>
              </Alert>
            ) : w.pending || w.outcome ? (
              <Result wizard={w} />
            ) : step === "enter" && status ? (
              <>
                <h2 className="text-base font-semibold">{t("Maintenance")}</h2>
                <p className="text-sm">
                  {t(
                    "Enter maintenance mode to lock the current topology before configuring new pools. S3 traffic continues.",
                  )}
                </p>
                <div className="space-y-2">
                  <h3 className="text-sm font-medium">{t("Active configuration")}</h3>
                  <pre dir="ltr" className="max-h-48 overflow-auto bg-muted p-3 whitespace-pre-wrap wrap-anywhere">
                    {status.activeVolumes.join("\n") || "—"}
                  </pre>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t(
                    "Finish any rebalance or decommission operation first. Maintenance ends automatically after a successful expansion.",
                  )}
                </p>
              </>
            ) : step === "confirm" ? (
              <Review wizard={w} />
            ) : (
              status &&
              draft && (
                <>
                  {step === "configure" || step === "offline" ? (
                    <ExpansionEditor draft={draft} onChange={w.edit} status={status} disabled={w.disabled} />
                  ) : (
                    <h2 className="text-base font-semibold">{t("Preflight")}</h2>
                  )}
                  {w.report && <ExpansionReport report={w.report} preflight={w.preflight} />}
                  {w.exportConfig && <ConfigExport config={w.exportConfig} />}
                  {step === "configure" && w.report && isExpansion(w.report) && hasJoiningNodes(w.report, status) && (
                    <div role="status" className="space-y-1 bg-muted p-3 text-sm wrap-anywhere">
                      <h3 className="font-semibold">{t("Start the new nodes")}</h3>
                      <p>
                        {t(
                          "Start only the new nodes with the full target RUSTFS_VOLUMES. Wait for pool_join_standby in their logs before running preflight.",
                        )}
                      </p>
                    </div>
                  )}
                </>
              )
            )}
          </CardContent>
          {status && !w.conflicting && <Actions wizard={w} canRebalance={canRebalance} />}
        </Card>
        <ExpansionTopology
          status={w.statusError ? null : status}
          report={w.report}
          preflight={w.preflight}
          outcome={w.outcome}
        />
      </div>
    </>
  )
}
