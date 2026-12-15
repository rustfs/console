"use client"

import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useRecoveryRead } from "@/hooks/use-recovery"
import { formatDateTime } from "@/lib/functions"
import type { RecoveryClient } from "@/lib/recovery"
import type { RecoveryTarget } from "@/lib/recovery-actions"
import { RecoveryFailure } from "./status"

export function Diagnostics({ client, target }: { client: RecoveryClient; target: RecoveryTarget }) {
  const { t } = useTranslation()
  const load = useCallback(
    (signal: AbortSignal) => client.diagnostics(target.nodeId, target.responsibilityId, signal),
    [client, target],
  )
  const { loading, data, refresh, stale, error } = useRecoveryRead(load, {
    enabled: true,
    identity: client,
    auto: false,
    resume: false,
  })
  const terminal = data?.terminal
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{t("Task sources and storage evidence")}</h3>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 sm:min-h-0"
          onClick={() => void refresh()}
          disabled={loading}
        >
          {t("Read diagnostics")}
        </Button>
      </div>
      {error && <RecoveryFailure error={error} />}
      {data && (
        <>
          {stale && <p>{t("Previous observation · may be stale")}</p>}
          <p>
            {t("Status observed at")} {formatDateTime(data.observedAtMs)}
          </p>
          <p className="break-all">
            {t("Process epoch")} <code>{data.processEpoch}</code>
          </p>
          {data.attempts.map((attempt, index) => (
            <p className="break-all" key={index}>
              <code>{attempt.taskId ?? "—"}</code> · {attempt.source} · {attempt.admission} ·{" "}
              {formatDateTime(attempt.observedAtMs)}
              {attempt.taskSource && (
                <span>
                  {" "}
                  · {t("Task source")} {attempt.taskSource}
                </span>
              )}
              {attempt.taskStatus && <span> · {attempt.taskStatus}</span>}
            </p>
          ))}
          <p>
            {terminal ? (
              <>
                {terminal.state === "repair_evidence"
                  ? t("Storage repair evidence recorded")
                  : terminal.state === "scope_retired"
                    ? t("Scope retired")
                    : terminal.state}
                {" · "}
                {formatDateTime(terminal.completedAtMs)}
              </>
            ) : (
              t("No stored conclusion observed")
            )}
          </p>
          <p className="text-muted-foreground">
            {t("Attempts are temporary. Task completion and scope retirement do not certify object contents.")}
          </p>
        </>
      )}
    </section>
  )
}
