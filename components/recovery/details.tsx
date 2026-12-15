"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import Link from "next/link"
import { Sheet, SheetHeader, SheetContent, SheetDescription, SheetTitle, SheetFooter } from "@/components/ui/sheet"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { useRecoveryRead } from "@/hooks/use-recovery"
import { formatDateTime, randomUUID } from "@/lib/functions"
import { nodeFailure, RecoveryClient, RecoveryError } from "@/lib/recovery"
import { mrfActionAvailability, riskConfirmationMatches, MRF_GUIDANCE } from "@/lib/recovery-display"
import { blocksAction, targetsMatch, type RecoveryTarget, type Snapshot } from "@/lib/recovery-actions"
import type { RecoveryActions } from "@/hooks/use-recovery-actions"
import type { MrfAction } from "@/types/recovery"
import { MrfStatus, RecoveryFailure, RecoveryMetadata } from "./status"
import { AttemptStatus } from "./tracking"
import { Diagnostics } from "./diagnostics"

export function RecoveryDetails({
  client,
  target,
  enabled,
  topology,
  store,
  authorize,
  canViewStatus,
  onVerify,
  onClose,
  onChanged,
}: {
  client: RecoveryClient
  target: RecoveryTarget
  enabled: boolean
  topology?: string
  store: RecoveryActions
  authorize: () => Promise<boolean>
  canViewStatus?: boolean
  onVerify?: (target: RecoveryTarget) => void
  onClose: () => void
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const [basic, setBasic] = useState<"refresh" | "recheck" | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showRisk, setShowRisk] = useState(false)
  const [riskSnapshot, setRiskSnapshot] = useState<Snapshot | null>(null)
  const [requestId, setRequestId] = useState("")
  const [reason, setReason] = useState("")
  const [reference, setReference] = useState("")
  const [risk, setRisk] = useState(false)
  const [unknownSource, setUnknownSource] = useState(false)
  const [changedIdentity, setChangedIdentity] = useState(false)
  const [invalidField, setInvalidField] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const acceptRiskRef = useRef<HTMLButtonElement>(null)
  const refreshRef = useRef<HTMLButtonElement>(null)
  const recheckRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const previousBasic = useRef(basic)
  const [expandedKey, setExpandedKey] = useState(false)
  const previousShowRisk = useRef(showRisk)
  const load = useCallback(
    (signal: AbortSignal) => client.mrfGet(target.nodeId, target.responsibilityId, signal),
    [client, target.nodeId, target.responsibilityId],
  )
  const observation = useRecoveryRead(load, { enabled, identity: client, resume: false })
  const reply = observation.data?.nodes.find((node) => node.nodeId === target.nodeId)?.reply
  const current = reply?.result === "get" ? reply.observation.responsibility : null
  const observedAt = reply?.result === "get" ? reply.observation.observedAtMs : null
  const notObserved = reply?.result === "get" && current === null
  const row = current ?? target.responsibility
  const available = current ? mrfActionAvailability(current) : { refresh: false, recheck: false, acceptRisk: false }
  const attempt = store.attempts.find((entry) => !entry.imported && targetsMatch(entry.target, target))
  const busy = !!attempt?.checking || attempt?.receipt === "sending" || attempt?.receipt === "preflight"
  const revision = reply?.result === "get" ? reply.observation.revision : undefined
  const fingerprint = observation.data?.topologyFingerprint
  const topologyChanged = Boolean(topology && fingerprint && topology !== fingerprint)
  const locked =
    !enabled ||
    busy ||
    observation.loading ||
    observation.stale ||
    Boolean(observation.error) ||
    !current ||
    topologyChanged ||
    !!(attempt && blocksAction(attempt))
  const riskMatches = Boolean(
    riskSnapshot &&
    riskSnapshot.revision === revision &&
    riskSnapshot.topology === fingerprint &&
    riskConfirmationMatches(riskSnapshot.responsibility, current),
  )
  const riskLocked = locked || !riskMatches
  const snapshot =
    current && fingerprint ? { ...target, responsibility: current, topology: fingerprint, revision } : null

  useEffect(() => {
    if (previousShowRisk.current === showRisk) return
    previousShowRisk.current = showRisk
    const focusTarget = showRisk
      ? formRef.current?.querySelector<HTMLElement>("#recovery-reason")
      : acceptRiskRef.current
    focusTarget?.focus()
  }, [showRisk])

  useEffect(() => {
    const previous = previousBasic.current
    previousBasic.current = basic
    if (basic) confirmRef.current?.focus()
    else if (previous) (previous === "recheck" ? recheckRef : refreshRef).current?.focus()
  }, [basic])

  const refreshStatus = async () => {
    if (attempt?.receipt !== "unknown") return observation.refresh()
    const result = await store.reconcile(attempt)
    if (result) observation.replace(result)
    else observation.invalidate()
  }

  const act = (action: MrfAction) => {
    if (locked || !riskSnapshot || !riskMatches) return
    if (revision) {
      action.expectedRevision = revision
      action.request.requestId ??= randomUUID()
    }
    void store.submit(riskSnapshot, action, authorize, (result) => {
      if (result) observation.replace(result)
      else observation.invalidate()
      onChanged()
      if (!store.snapshot().some((entry) => targetsMatch(entry.target, target) && blocksAction(entry))) {
        setBasic(null)
        setShowRisk(false)
      }
    })
  }

  const basicAction = (action: "refresh" | "recheck") => {
    if (!current || !available[action] || !snapshot || locked) return
    setBasic(action)
    setRiskSnapshot(snapshot)
  }

  const submitRisk = (event: React.FormEvent) => {
    event.preventDefault()
    if (!current || !riskSnapshot || !available.acceptRisk || riskLocked) return
    const bytes = (value: string) => new TextEncoder().encode(value.trim()).length
    const invalid =
      !reason.trim() || bytes(reason) > 1024
        ? "reason"
        : !reference.trim() || bytes(reference) > 256
          ? "reference"
          : !risk
            ? "risk"
            : !current.sourceBucketIncarnationId && !unknownSource
              ? "unknown-source"
              : current.status === "bucket_incarnation_changed" && !changedIdentity
                ? "changed-identity"
                : null
    setInvalidField(invalid)
    if (invalid) {
      formRef.current?.querySelector<HTMLElement>(`[id="recovery-${invalid}"]`)?.focus()
      return
    }
    void act({
      nodeId: target.nodeId,
      request: {
        action: "acceptUnverifiedRisk",
        responsibilityId: riskSnapshot.responsibility.responsibilityId,
        expectedBucketIncarnationId: riskSnapshot.responsibility.bucketIncarnationId,
        requestId,
        reason: reason.trim(),
        reference: reference.trim(),
        acknowledgeUnverifiedDataRisk: true,
        acknowledgeUnknownSourceIncarnation: !current.sourceBucketIncarnationId && unknownSource,
        acknowledgeBucketIncarnationMismatch: current.status === "bucket_incarnation_changed" && changedIdentity,
      },
    })
  }

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <SheetContent
        showCloseButton={!busy}
        className="data-[side=right]:h-dvh data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        <SheetHeader className="shrink-0 gap-2 border-b pe-12">
          <SheetTitle>{t("Recovery responsibility")}</SheetTitle>
          <SheetDescription className="line-clamp-2 break-all">
            {row ? row.bucket + " / " + row.object : target.responsibilityId}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <MrfStatus status={current ? current.status : "unknown"} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || observation.loading || !enabled}
              onClick={() => void refreshStatus()}
              className="min-h-11 sm:min-h-0"
            >
              <RiRefreshLine data-icon="inline-start" />
              {t("Refresh status")}
            </Button>
          </div>
          {observation.loading && (
            <p role="status" className="flex items-center gap-2 text-sm">
              <Spinner />
              {t("Reading responsibility")}
            </p>
          )}
          {observation.error && <RecoveryFailure error={observation.error} onRetry={() => void refreshStatus()} />}
          {observation.stale && (
            <p className="text-sm text-muted-foreground">{t("Previous observation · may be stale")}</p>
          )}
          {notObserved && (
            <Alert>
              <AlertTitle>{t("Current record not observed")}</AlertTitle>
              <AlertDescription>
                {t(
                  "The responsibility is not visible in this runtime. This does not confirm retirement or data integrity. The historical identity remains shown below.",
                )}
              </AlertDescription>
            </Alert>
          )}
          {observation.data && reply?.result !== "get" && (
            <RecoveryFailure error={nodeFailure(observation.data.nodes[0])} />
          )}
          {topologyChanged && <RecoveryFailure error={new RecoveryError("topology")} />}
          {attempt && <AttemptStatus attempt={attempt} endpoint={client.endpoint} />}
          <RecoveryMetadata
            items={[
              [t("Node"), observation.data?.nodes[0]?.host ?? target.host],
              [t("Responsibility ID"), <code key="id">{target.responsibilityId}</code>],
              [t("Node ID"), <code key="owner">{target.nodeId}</code>],
              ...(row?.deleteTransactionId
                ? [[t("Delete transaction ID"), row.deleteTransactionId] as [string, string]]
                : []),
            ]}
          />
          {row && (
            <>
              <div className="flex flex-col items-start gap-1">
                <p
                  id="recovery-object-key"
                  className={
                    expandedKey
                      ? "break-all whitespace-pre-wrap font-mono"
                      : "line-clamp-3 break-all whitespace-pre-wrap font-mono"
                  }
                >
                  {row.object}
                </p>
                {row.object.length > 60 && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-expanded={expandedKey}
                    aria-controls="recovery-object-key"
                    className="min-h-11 sm:min-h-0"
                    onClick={() => setExpandedKey(!expandedKey)}
                  >
                    {expandedKey ? t("Collapse") : t("Show full object key")}
                  </Button>
                )}
                <Button
                  variant="outline"
                  className="min-h-11 sm:min-h-0"
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(row.object)
                      setCopied(true)
                      setCopyFailed(false)
                    } catch {
                      setCopyFailed(true)
                    }
                  }}
                >
                  {t(copied ? "Copied" : "Copy object key")}
                </Button>
                {copyFailed && <span role="alert">{t("Select and copy the full key above.")}</span>}
              </div>
              {current && (
                <p className="text-sm font-medium">
                  {t(
                    Object.hasOwn(MRF_GUIDANCE, current.status)
                      ? MRF_GUIDANCE[current.status]
                      : "Unknown state. Read only. Check the server version.",
                  )}
                </p>
              )}
              {row.status.startsWith("blocked_delete_") && (
                <a
                  href="https://github.com/rustfs/rustfs/blob/main/docs/operations/delete-transaction-recovery.md"
                  rel="noreferrer"
                  target="_blank"
                  className="underline"
                >
                  {t("Delete transaction recovery guide")}
                </a>
              )}
              <RecoveryMetadata
                items={[
                  [t("Source bucket identity"), row.sourceBucketIncarnationId ?? t("Unknown")],
                  [t("Observed bucket identity"), row.bucketIncarnationId ?? t("Unknown")],
                  [t("Version slot"), row.versionId ?? t("Null / unversioned slot")],
                  [t("Pool / set"), `${row.poolIndex ?? "—"} / ${row.setIndex ?? "—"}`],
                  [t("Responsibility recorded at"), formatDateTime(row.enqueuedAtMs, t("Unknown"))],
                  [t("Status observed at"), observedAt ? formatDateTime(observedAt) : t("Unknown")],
                  ...(row.heldSinceMs != null
                    ? [[t("Held since"), formatDateTime(row.heldSinceMs)] as [string, string]]
                    : []),
                  ...(row.lastIdentityProbeResult
                    ? [[t("Probe result"), row.lastIdentityProbeResult] as [string, string]]
                    : []),
                  ...(row.nextIdentityProbeAtMs != null
                    ? [[t("Next identity probe"), formatDateTime(row.nextIdentityProbeAtMs)] as [string, string]]
                    : []),
                  [
                    t("Last identity probe"),
                    row.lastIdentityProbeAtMs ? formatDateTime(row.lastIdentityProbeAtMs) : t("Unknown"),
                  ],
                ]}
              />
              <Alert>
                <AlertDescription>
                  {t(
                    row.status === "held_unverified_legacy"
                      ? "The last eligible shard check completed, but independent integrity evidence was unavailable. This responsibility remains unverified."
                      : "This is a historical recovery responsibility, not a certificate for the current object. Refreshing identity or accepting risk does not verify content.",
                  )}
                </AlertDescription>
              </Alert>
              {row.accepted && (
                <section className="flex flex-col gap-3" aria-labelledby="recovery-disposition-title">
                  <h3 id="recovery-disposition-title" className="text-sm font-semibold">
                    {t("Recorded risk acceptance")}
                  </h3>
                  <RecoveryMetadata
                    items={[
                      [t("Operator"), row.accepted.actor],
                      [t("Recorded at"), formatDateTime(row.accepted.acceptedAtMs)],
                      [t("Reason"), row.accepted.reason],
                      [t("Reference"), row.accepted.reference],
                      [t("Request ID"), row.accepted.requestId],
                    ]}
                  />
                </section>
              )}
              <div className="flex flex-wrap items-center gap-3">
                {onVerify && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 sm:min-h-0"
                    disabled={busy}
                    onClick={() => onVerify({ ...target, responsibility: row })}
                  >
                    {t("Independent verification")}
                  </Button>
                )}
                {canViewStatus && (
                  <Link className="underline" href="/status/#recovery-sources" target="_blank" rel="noreferrer">
                    {t("Running Status")}
                  </Link>
                )}
              </div>
              {current && !revision && (
                <p className="text-muted-foreground">
                  {t(
                    "Legacy node. Concurrent changes cannot be checked atomically and not all actions have stored receipts.",
                  )}
                </p>
              )}
              {basic ? (
                <Alert>
                  <AlertTitle>{t(basic === "refresh" ? "Refresh identity" : "Submit recheck")}</AlertTitle>
                  <AlertDescription id="recovery-confirm-description">
                    {t(
                      basic === "refresh"
                        ? "This requests a new bucket identity observation and may change this record."
                        : "Recheck performs a deep shard check and may consume storage I/O. It requires matching source and current bucket identities; submission is not verification.",
                    )}
                  </AlertDescription>
                </Alert>
              ) : !showRisk ? (
                <section className="flex flex-col gap-3" aria-labelledby="recovery-actions-title">
                  <h3 id="recovery-actions-title" className="text-sm font-semibold">
                    {t("Actions")}
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      ref={refreshRef}
                      disabled={locked || !available.refresh}
                      onClick={() => basicAction("refresh")}
                      className="min-h-11 sm:min-h-0"
                    >
                      {t("Refresh identity")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      ref={recheckRef}
                      disabled={locked || !available.recheck}
                      onClick={() => basicAction("recheck")}
                      className="min-h-11 sm:min-h-0"
                    >
                      {t("Submit recheck")}
                    </Button>
                    <Button
                      ref={acceptRiskRef}
                      type="button"
                      variant="outline"
                      disabled={locked || !available.acceptRisk}
                      onClick={() => {
                        setRequestId(randomUUID())
                        setRiskSnapshot(snapshot)
                        setRisk(false)
                        setUnknownSource(false)
                        setChangedIdentity(false)
                        setInvalidField(null)
                        setShowRisk(true)
                      }}
                      className="min-h-11 sm:min-h-0"
                    >
                      {t("Accept unverified risk")}
                    </Button>
                  </div>
                  {!available.recheck && (
                    <p>{t("Rechecking requires a held record and matching source and current bucket identities.")}</p>
                  )}
                  {!available.acceptRisk && <p>{t("This record cannot accept risk in its current state.")}</p>}
                </section>
              ) : (
                <form id="recovery-risk-form" ref={formRef} onSubmit={submitRisk} noValidate>
                  <FieldGroup>
                    {!riskMatches && !observation.loading && (
                      <Alert variant="destructive">
                        <AlertDescription>
                          {t(
                            "The responsibility changed after confirmation began. Go back and reopen risk acceptance to review the new identity.",
                          )}
                        </AlertDescription>
                      </Alert>
                    )}
                    <Field data-invalid={invalidField === "reason"} data-disabled={riskLocked}>
                      <FieldLabel htmlFor="recovery-reason">{t("Reason")}</FieldLabel>
                      <Textarea
                        id="recovery-reason"
                        name="reason"
                        required
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        disabled={riskLocked}
                        aria-invalid={invalidField === "reason"}
                        aria-describedby="recovery-reason-help"
                        maxLength={1024}
                      />
                      <FieldDescription id="recovery-reason-help">
                        {t("Explain why you accept the risk. Maximum 1024 UTF-8 bytes.")}
                      </FieldDescription>
                    </Field>
                    <Field data-invalid={invalidField === "reference"} data-disabled={riskLocked}>
                      <FieldLabel htmlFor="recovery-reference">{t("Reference")}</FieldLabel>
                      <Input
                        id="recovery-reference"
                        name="reference"
                        required
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                        disabled={riskLocked}
                        aria-invalid={invalidField === "reference"}
                        aria-describedby="recovery-reference-help"
                        maxLength={256}
                      />
                      <FieldDescription id="recovery-reference-help">
                        {t("Link an incident or decision record. Maximum 256 UTF-8 bytes.")}
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="recovery-request-id">{t("Request ID")}</FieldLabel>
                      <Input
                        id="recovery-request-id"
                        name="requestId"
                        readOnly
                        value={requestId}
                        className="font-mono"
                      />
                    </Field>
                    <FieldSet disabled={riskLocked}>
                      <FieldLegend variant="label">{t("Acknowledge unverified data")}</FieldLegend>
                      <Field orientation="horizontal" data-invalid={invalidField === "risk"}>
                        <Checkbox
                          id="recovery-risk"
                          name="risk"
                          checked={risk}
                          onCheckedChange={(value) => setRisk(value === true)}
                          aria-invalid={invalidField === "risk"}
                        />
                        <FieldLabel htmlFor="recovery-risk">
                          {t("I accept the data risk. This does not verify data or remove the responsibility.")}
                        </FieldLabel>
                      </Field>
                      {!row.sourceBucketIncarnationId && (
                        <Field orientation="horizontal" data-invalid={invalidField === "unknown-source"}>
                          <Checkbox
                            id="recovery-unknown-source"
                            name="unknownSource"
                            checked={unknownSource}
                            onCheckedChange={(value) => setUnknownSource(value === true)}
                            aria-invalid={invalidField === "unknown-source"}
                          />
                          <FieldLabel htmlFor="recovery-unknown-source">
                            {t("I acknowledge that the original bucket identity is unknown.")}
                          </FieldLabel>
                        </Field>
                      )}
                      {row.status === "bucket_incarnation_changed" && (
                        <Field orientation="horizontal" data-invalid={invalidField === "changed-identity"}>
                          <Checkbox
                            id="recovery-changed-identity"
                            name="changedIdentity"
                            checked={changedIdentity}
                            onCheckedChange={(value) => setChangedIdentity(value === true)}
                            aria-invalid={invalidField === "changed-identity"}
                          />
                          <FieldLabel htmlFor="recovery-changed-identity">
                            {t("I acknowledge that the source and current bucket identities differ.")}
                          </FieldLabel>
                        </Field>
                      )}
                    </FieldSet>
                    {invalidField && (
                      <p role="alert" className="text-sm text-destructive">
                        {t("Complete the required fields and acknowledgments within their limits.")}
                      </p>
                    )}
                  </FieldGroup>
                </form>
              )}
            </>
          )}
          <Diagnostics client={client} target={target} />
        </div>
        <SheetFooter className="shrink-0 border-t sm:flex-row sm:justify-end">
          {basic && (
            <Button
              type="button"
              ref={confirmRef}
              aria-describedby="recovery-confirm-description"
              disabled={riskLocked}
              className="min-h-11 sm:min-h-0"
              onClick={() => {
                if (current && basic && available[basic])
                  act({
                    nodeId: target.nodeId,
                    request: {
                      action: basic,
                      responsibilityId: current.responsibilityId,
                      expectedBucketIncarnationId: current.bucketIncarnationId,
                    },
                  })
              }}
            >
              {t("Confirm")}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => (basic ? setBasic(null) : showRisk ? setShowRisk(false) : onClose())}
            className="min-h-11 sm:min-h-0"
          >
            {t(showRisk || basic ? "Back" : "Close")}
          </Button>
          {showRisk && (
            <Button type="submit" form="recovery-risk-form" disabled={riskLocked} className="min-h-11 sm:min-h-0">
              {busy && <Spinner data-icon="inline-start" />}
              {t("Record risk acceptance")}
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
