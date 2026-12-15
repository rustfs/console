"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import type { RecoveryActions } from "@/hooks/use-recovery-actions"
import { formatDateTime } from "@/lib/functions"
import { asRecoveryError, MAX_BYTES, nodeId, RecoveryError, uuid } from "@/lib/recovery"
import {
  blocksAction,
  parseReconciliation,
  reconciliationPackage,
  type Attempt,
  type RecoveryTarget,
} from "@/lib/recovery-actions"
import { exportRecoveryJson, RecoveryFailure } from "./status"

const receiptLabels = {
  preflight: "Checking original record",
  sending: "Sending request",
  not_sent: "Not sent",
  acknowledged: "Acknowledged",
  rejected: "Rejected",
  unknown: "Action result unconfirmed",
}
const observationLabels = {
  unread: "Not checked",
  absent: "Current record not observed",
  changed: "Record changed",
  active: "Pending or checking",
  parked: "Still retained",
  unavailable: "Unavailable",
}
const actions = {
  refresh: "Refresh identity",
  recheck: "Submit recheck",
  acceptUnverifiedRisk: "Accept unverified risk",
}

export function AttemptStatus({ attempt, endpoint }: { attempt: Attempt; endpoint: string }) {
  const { t } = useTranslation()
  const { command, receipt, observation, observedAtMs } = attempt
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <p role="status" className="font-medium">
        {t(actions[command.request.action])} · {t(receiptLabels[receipt])} · {t(observationLabels[observation])}
      </p>
      {attempt.source === "acceptance" && (
        <p>{t("Risk acceptance confirmed by the matching request ID and audit fields. Data remains unverified.")}</p>
      )}
      {attempt.source === "receipt" && <p>{t("Matched a stored action receipt. Content remains unverified.")}</p>}
      {attempt.source === "direct" && (
        <p>
          {t(
            command.request.action === "recheck"
              ? "Recheck submitted. Its result is not yet confirmed."
              : command.request.action === "refresh"
                ? "Identity refreshed. Data remains unverified."
                : "Risk acceptance recorded. The unverified responsibility is retained.",
          )}
        </p>
      )}
      {command.request.requestId && (
        <p className="break-all text-xs">
          {t("Request ID")} <code>{command.request.requestId}</code>
        </p>
      )}
      {observedAtMs != null && (
        <p className="text-xs">
          {t("Status observed at")} {formatDateTime(observedAtMs)}
        </p>
      )}
      {attempt.error && <RecoveryFailure error={attempt.error} />}
      {attempt.readError && <RecoveryFailure error={attempt.readError} />}
      {attempt.receiptError && <RecoveryFailure error={attempt.receiptError} />}
      {attempt.receipt === "unknown" && (
        <p className="text-muted-foreground">
          {t("Read the original record or export this request for review. Never infer success from its current state.")}
        </p>
      )}
      {attempt.latest && attempt.observation === "changed" && (
        <p className="break-all text-xs">
          {t("Observed bucket identity")} {attempt.latest.bucketIncarnationId ?? t("Unknown")} · {attempt.latest.status}
        </p>
      )}
      {receipt !== "preflight" && (
        <>
          <p className="text-xs text-muted-foreground">
            {t(
              "Exports may contain object names, reasons and ticket references. Share only with authorized operators.",
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 max-w-full self-start whitespace-normal sm:min-h-0"
            onClick={() =>
              exportRecoveryJson("mrf-" + attempt.localId + ".json", reconciliationPackage(attempt, endpoint))
            }
          >
            {t("Export reconciliation details")}
          </Button>
        </>
      )}
    </div>
  )
}

export function Tracking({
  store,
  endpoint,
  onInspect,
}: {
  store: RecoveryActions
  endpoint: string
  onInspect: (target: RecoveryTarget) => void
}) {
  const { t } = useTranslation()
  const [node, setNode] = useState("")
  const [id, setId] = useState("")
  const [error, setError] = useState<RecoveryError | null>(null)
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  useEffect(
    () => () => {
      generation.current++
    },
    [],
  )
  const lookup = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const owner = node.trim()
    const responsibilityId = id.trim().toLowerCase()
    if (!nodeId(owner) || !uuid(responsibilityId)) {
      setError(new RecoveryError("invalid-input"))
      event.currentTarget.querySelector<HTMLInputElement>(nodeId(owner) ? "#mrf-id" : "#mrf-node")?.focus()
      return
    }
    setError(null)
    onInspect({ nodeId: owner, host: owner, responsibilityId })
  }
  const importFile = async (file?: File) => {
    if (!file || busy) return
    const active = ++generation.current
    setBusy(true)
    setError(null)
    try {
      if (file.size > MAX_BYTES) throw new RecoveryError("invalid-input")
      const command = parseReconciliation(JSON.parse(await file.text()), endpoint)
      if (active === generation.current) await store.importCommand(command)
    } catch (cause) {
      if (active === generation.current)
        setError(cause instanceof SyntaxError ? new RecoveryError("invalid-input") : asRecoveryError(cause))
    } finally {
      if (active === generation.current) setBusy(false)
    }
  }
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <details>
        <summary className="cursor-pointer py-3 text-sm font-medium">
          {t("Look up by node and ID or import a reconciliation file")}
        </summary>
        <form className="flex flex-col gap-3 py-3 sm:flex-row sm:items-end" onSubmit={lookup}>
          <Field className="sm:flex-1">
            <FieldLabel htmlFor="mrf-node">{t("Node ID")}</FieldLabel>
            <Input
              id="mrf-node"
              name="nodeId"
              value={node}
              onChange={(e) => setNode(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error && !nodeId(node.trim())}
            />
          </Field>
          <Field className="sm:flex-1">
            <FieldLabel htmlFor="mrf-id">{t("Responsibility ID")}</FieldLabel>
            <Input
              id="mrf-id"
              name="responsibilityId"
              value={id}
              onChange={(e) => setId(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error && !uuid(id.trim())}
            />
          </Field>
          <Button type="submit" className="min-h-11 sm:min-h-0">
            {t("View details")}
          </Button>
        </form>
        <Field className="max-w-md">
          <FieldLabel htmlFor="mrf-file">{t("Import MRF reconciliation file (read only, up to 8 MiB)")}</FieldLabel>
          <Input
            id="mrf-file"
            name="reconciliation"
            type="file"
            accept="application/json,.json"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ""
              void importFile(file)
            }}
          />
        </Field>
        {error && <RecoveryFailure error={error} />}
      </details>
      {store.attempts.length > 0 && (
        <details open>
          <summary className="cursor-pointer py-2 text-sm font-medium">
            {t("Actions in this session")} ({store.attempts.length})
          </summary>
          {store.attempts.some(blocksAction) && (
            <p className="text-sm">
              {t("Export pending requests before leaving. This page keeps them in memory only.")}
            </p>
          )}
          <div className="divide-y">
            {store.attempts.map((entry) => (
              <article key={entry.localId} className="flex min-w-0 flex-col gap-3 py-4 md:flex-row">
                <div className="min-w-0 break-all md:w-1/3">
                  <h3 className="font-medium">{entry.target.host}</h3>
                  <code>{entry.target.responsibilityId}</code>
                  {entry.target.responsibility && (
                    <p className="line-clamp-3">
                      {entry.target.responsibility.bucket} / {entry.target.responsibility.object}
                    </p>
                  )}
                  {entry.imported && <p>{t("Imported request · read only")}</p>}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <AttemptStatus attempt={entry} endpoint={endpoint} />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 sm:min-h-0"
                      disabled={busy || entry.checking || ["preflight", "sending"].includes(entry.receipt)}
                      onClick={async () => {
                        setBusy(true)
                        try {
                          await store.reconcile(entry)
                        } finally {
                          setBusy(false)
                        }
                      }}
                    >
                      {t("Refresh status")}
                    </Button>
                    {!entry.imported && (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 sm:min-h-0"
                        onClick={() => onInspect(entry.target)}
                      >
                        {t("View details")}
                      </Button>
                    )}
                    {entry.receipt === "unknown" &&
                      !entry.released &&
                      !entry.imported &&
                      !entry.command.expectedRevision &&
                      entry.command.request.action !== "acceptUnverifiedRisk" &&
                      entry.latest &&
                      !entry.readError && (
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 whitespace-normal sm:min-h-0"
                          disabled={busy}
                          onClick={() => store.release(entry)}
                        >
                          {t("End tracking · leave result unknown")}
                        </Button>
                      )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
