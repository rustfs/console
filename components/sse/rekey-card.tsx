"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useSSE } from "@/hooks/use-sse"
import { KmsRekeyUnconfirmed } from "@/lib/admin-kms-rekey"
import { useMessage } from "@/lib/feedback/message"
import {
  buildRekeyStartRequest,
  isRekeyAlreadyRunningError,
  isRekeyNeverRanError,
  isRekeyUnsupportedError,
} from "@/lib/sse/rekey"
import type { KmsRekeyJobSnapshot } from "@/types/kms"

const POLL_INTERVAL_MS = 3000

function getRekeyStateBadgeVariant(state: KmsRekeyJobSnapshot["state"]) {
  if (state === "running") return "secondary" as const
  if (state === "cancelled") return "destructive" as const
  return "outline" as const
}

interface RekeyCardProps {
  rewrapSupported?: boolean
}

export function RekeyCard({ rewrapSupported }: RekeyCardProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "kms:Rekey" }])
  const canRekey = canAction("kms:Rekey")
  const { startRekey, getRekeyStatus, cancelRekey } = useSSE()

  const [snapshot, setSnapshot] = React.useState<KmsRekeyJobSnapshot | null>(null)
  const [neverRan, setNeverRan] = React.useState(false)
  const [statusErrorMessage, setStatusErrorMessage] = React.useState<string | null>(null)
  const [loadingSnapshot, setLoadingSnapshot] = React.useState(rewrapSupported !== false)
  const [submittedScope, setSubmittedScope] = React.useState<{ jobId: string; prefix?: string } | null>(null)
  const [startingSweep, setStartingSweep] = React.useState(false)
  const [cancellingSweep, setCancellingSweep] = React.useState(false)
  const [bucketsInput, setBucketsInput] = React.useState("")
  const [prefixInput, setPrefixInput] = React.useState("")
  const [confirmStartOpen, setConfirmStartOpen] = React.useState(false)
  const requestRef = React.useRef(0)

  const refreshSnapshot = React.useCallback(
    async (current?: KmsRekeyJobSnapshot) => {
      const requestId = ++requestRef.current
      try {
        const result = await getRekeyStatus(current)
        if (requestId !== requestRef.current) return
        setSnapshot(result)
        setNeverRan(false)
        setStatusErrorMessage(null)
      } catch (error) {
        if (requestId !== requestRef.current) return
        if (isRekeyNeverRanError(error)) {
          setSnapshot(null)
          setNeverRan(true)
          setStatusErrorMessage(null)
        } else {
          setStatusErrorMessage((error as Error).message || t("Failed to load rekey sweep status"))
        }
      } finally {
        if (requestId === requestRef.current) setLoadingSnapshot(false)
      }
    },
    [getRekeyStatus, t],
  )

  React.useEffect(() => {
    setSnapshot(null)
    setSubmittedScope(null)
    setNeverRan(false)
    setStatusErrorMessage(null)
    setConfirmStartOpen(false)
    if (!canRekey || rewrapSupported === false) {
      requestRef.current += 1
      return
    }
    setLoadingSnapshot(true)
    void refreshSnapshot()
    return () => {
      requestRef.current += 1
    }
  }, [canRekey, refreshSnapshot, rewrapSupported])

  const isSweepRunning = snapshot?.state === "running"

  React.useEffect(() => {
    if (!isSweepRunning) return
    if (!canRekey || rewrapSupported === false || cancellingSweep || statusErrorMessage) return
    let pending = false
    const intervalId = setInterval(async () => {
      if (pending) return
      pending = true
      await refreshSnapshot(snapshot)
      pending = false
    }, POLL_INTERVAL_MS)
    return () => clearInterval(intervalId)
  }, [canRekey, isSweepRunning, refreshSnapshot, rewrapSupported, snapshot, cancellingSweep, statusErrorMessage])

  const handleStartSweep = async () => {
    if (startingSweep || isSweepRunning || statusErrorMessage) return
    const requestId = ++requestRef.current
    setConfirmStartOpen(false)
    setStartingSweep(true)
    try {
      if (!(await checkAction("kms:Rekey"))) throw new Error(t("Access Denied"))
      if (requestId !== requestRef.current) return
      const request = buildRekeyStartRequest(bucketsInput, prefixInput)
      const result = await startRekey(request)
      if (requestId !== requestRef.current) return
      setSubmittedScope({ jobId: result.job_id, prefix: request.prefix })
      setSnapshot(result)
      setNeverRan(false)
      setStatusErrorMessage(null)
      message.success(t("Rekey sweep started"))
    } catch (error) {
      if (requestId !== requestRef.current) return
      if (error instanceof KmsRekeyUnconfirmed) {
        setStatusErrorMessage(t("Unconfirmed"))
      } else if (isRekeyAlreadyRunningError(error)) {
        message.warning(t("A rekey sweep is already running. Showing its progress."))
        await refreshSnapshot()
      } else if (isRekeyUnsupportedError(error)) {
        message.error(t("The configured KMS backend does not support rewrapping data-key envelopes."))
      } else {
        message.error((error as Error).message || t("Failed to start rekey sweep"))
      }
    } finally {
      setStartingSweep(false)
    }
  }

  const handleCancelSweep = async () => {
    if (!snapshot || !isSweepRunning || cancellingSweep || statusErrorMessage) return
    const requestId = ++requestRef.current
    setCancellingSweep(true)
    try {
      if (!(await checkAction("kms:Rekey"))) throw new Error(t("Access Denied"))
      if (requestId !== requestRef.current) return
      const result = await cancelRekey(snapshot)
      if (requestId !== requestRef.current) return
      setSnapshot(result)
      message.success(t("Rekey sweep cancellation requested"))
    } catch (error) {
      if (requestId !== requestRef.current) return
      if (error instanceof KmsRekeyUnconfirmed) {
        setStatusErrorMessage(t("Unconfirmed"))
      } else if (isRekeyNeverRanError(error)) {
        setSnapshot(null)
        setNeverRan(true)
      } else {
        message.error((error as Error).message || t("Failed to cancel rekey sweep"))
      }
    } finally {
      setCancellingSweep(false)
    }
  }

  return (
    <>
      <Card className="shadow-none">
        <CardHeader className="gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-base font-semibold sm:text-lg">{t("Rekey Existing Objects")}</h2>
              <CardDescription>
                {t(
                  "After rotating a master key, rewrap the data-key envelopes of existing objects to the current key version.",
                )}
              </CardDescription>
            </div>
            {rewrapSupported !== false ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!canRekey || loadingSnapshot || startingSweep || cancellingSweep}
                onClick={() => void refreshSnapshot()}
              >
                {loadingSnapshot ? <Spinner className="size-4" /> : <RiRefreshLine className="size-4" aria-hidden />}
                {t("Refresh")}
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {rewrapSupported === false ? (
            <Alert>
              <AlertTitle>{t("Not available for this backend")}</AlertTitle>
              <AlertDescription>
                {t("The configured KMS backend does not support rewrapping data-key envelopes.")}
              </AlertDescription>
            </Alert>
          ) : (
            <>
              {rewrapSupported === undefined && (
                <p className="text-sm text-muted-foreground">
                  {t("The server checks backend support when a sweep starts.")}
                </p>
              )}
              <FieldGroup className="grid gap-4 lg:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="rekeyBuckets">{t("Buckets")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="rekeyBuckets"
                      name="rekeyBuckets"
                      value={bucketsInput}
                      onChange={(event) => setBucketsInput(event.target.value)}
                      autoComplete="off"
                      placeholder={t("Leave blank to sweep all buckets")}
                      spellCheck={false}
                      disabled={!canRekey || isSweepRunning || startingSweep}
                    />
                  </FieldContent>
                  <FieldDescription>
                    {t("Comma-separated bucket names. Leave blank to sweep all buckets.")}
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="rekeyPrefix">{t("Object Key Prefix")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="rekeyPrefix"
                      name="rekeyPrefix"
                      value={prefixInput}
                      onChange={(event) => setPrefixInput(event.target.value)}
                      autoComplete="off"
                      placeholder={t("Optional prefix such as photos/")}
                      spellCheck={false}
                      disabled={!canRekey || isSweepRunning || startingSweep}
                    />
                  </FieldContent>
                  <FieldDescription>{t("Only objects whose keys start with this prefix are swept.")}</FieldDescription>
                </Field>
              </FieldGroup>

              <div className="flex flex-wrap items-center justify-end gap-2">
                {isSweepRunning ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canRekey || cancellingSweep || Boolean(statusErrorMessage)}
                    onClick={handleCancelSweep}
                  >
                    {cancellingSweep ? <Spinner className="size-4" /> : null}
                    {t("Cancel Sweep")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  disabled={
                    !canRekey || loadingSnapshot || isSweepRunning || startingSweep || Boolean(statusErrorMessage)
                  }
                  onClick={() => setConfirmStartOpen(true)}
                >
                  {startingSweep ? <Spinner className="size-4" /> : null}
                  {t("Start Rekey Sweep")}
                </Button>
              </div>

              {statusErrorMessage ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to load rekey sweep status")}</AlertTitle>
                  <AlertDescription>{statusErrorMessage}</AlertDescription>
                </Alert>
              ) : loadingSnapshot ? (
                <div className="flex items-center justify-center border py-10">
                  <Spinner className="size-5" />
                </div>
              ) : neverRan ? (
                <div className="border border-dashed py-10 text-center text-sm text-muted-foreground">
                  {t("No rekey sweep has run yet")}
                </div>
              ) : snapshot ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <Badge variant={getRekeyStateBadgeVariant(snapshot.state)} className="uppercase">
                      {snapshot.state === "running"
                        ? t("Running")
                        : snapshot.state === "cancelled"
                          ? t("Sweep cancelled")
                          : t("Sweep completed")}
                    </Badge>
                    {isSweepRunning && snapshot.current_bucket ? (
                      <span className="break-all text-sm text-muted-foreground">
                        {t("Scanning bucket {bucket}", { bucket: snapshot.current_bucket })}
                      </span>
                    ) : null}
                  </div>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-2 text-sm">
                    <dt className="text-muted-foreground">{t("Latest sweep on this node")}</dt>
                    <dd className="break-all">{snapshot.job_id}</dd>
                    <dt className="text-muted-foreground">{t("Buckets")}</dt>
                    <dd className="break-all">{snapshot.buckets?.join(", ") || t("All buckets")}</dd>
                    {snapshot.job_id && submittedScope?.jobId === snapshot.job_id && (
                      <>
                        <dt className="text-muted-foreground">{t("Submitted prefix")}</dt>
                        <dd className="break-all">{submittedScope.prefix || t("All prefixes")}</dd>
                      </>
                    )}
                  </dl>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                    <div className="border bg-muted/40 p-3">
                      <p className="text-xs text-muted-foreground">{t("Versions scanned")}</p>
                      <p className="text-sm font-medium text-foreground">{snapshot.scanned}</p>
                    </div>
                    <div className="border bg-muted/40 p-3">
                      <p className="text-xs text-muted-foreground">{t("Rewrapped")}</p>
                      <p className="text-sm font-medium text-foreground">{snapshot.rewrapped}</p>
                    </div>
                    <div className="border bg-muted/40 p-3">
                      <p className="text-xs text-muted-foreground">{t("Already current")}</p>
                      <p className="text-sm font-medium text-foreground">{snapshot.already_current}</p>
                    </div>
                    <div className="border bg-muted/40 p-3">
                      <p className="text-xs text-muted-foreground">{t("Not applicable")}</p>
                      <p className="text-sm font-medium text-foreground">{snapshot.not_applicable}</p>
                    </div>
                    <div
                      className={
                        snapshot.failed > 0
                          ? "border border-destructive bg-destructive/10 p-3"
                          : "border bg-muted/40 p-3"
                      }
                    >
                      <p className={snapshot.failed > 0 ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                        {t("Versions failed")}
                      </p>
                      <p
                        className={
                          snapshot.failed > 0
                            ? "text-sm font-medium text-destructive"
                            : "text-sm font-medium text-foreground"
                        }
                      >
                        {snapshot.failed}
                      </p>
                    </div>
                  </div>
                  {!isSweepRunning && snapshot.failed > 0 ? (
                    <Alert variant="destructive">
                      <AlertTitle>{t("Some object versions failed to rewrap")}</AlertTitle>
                      <AlertDescription>
                        {t(
                          "The sweep is idempotent: run it again to retry only the failed versions. Details are in the server log.",
                        )}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirmStartOpen} onOpenChange={setConfirmStartOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Start Rekey Sweep")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "This scans the metadata of every selected object version and issues KMS calls to rewrap outdated envelopes. On large buckets this can take a long time.",
              )}
            </AlertDialogDescription>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-2 text-sm">
              <dt className="text-muted-foreground">{t("Buckets")}</dt>
              <dd className="break-all">
                {buildRekeyStartRequest(bucketsInput, prefixInput).buckets?.join(", ") || t("All buckets")}
              </dd>
              <dt className="text-muted-foreground">{t("Object Key Prefix")}</dt>
              <dd className="break-all">{prefixInput.trim() || t("All prefixes")}</dd>
            </dl>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={!canRekey || startingSweep || cancellingSweep} onClick={handleStartSweep}>
              {t("Start Rekey Sweep")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
