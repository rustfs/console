import { RiErrorWarningLine, RiQuestionLine } from "@remixicon/react"
import type { InfrastructureHealth, ReplacementRecoveryState } from "@/lib/performance-data"
import { cn } from "@/lib/utils"

type Translate = (key: string) => string

function recoveryStateLabel(state: ReplacementRecoveryState, t: Translate) {
  switch (state) {
    case "waiting_for_replacement":
      return t("Waiting for replacement")
    case "running":
      return t("Running")
    case "incomplete":
      return t("Incomplete")
    case "unrecoverable":
      return t("Unrecoverable")
    case "cleanup_pending":
      return t("Cleanup pending")
    default:
      return t("Unknown")
  }
}

export function PerformanceRecoveryWarnings({
  health,
  stale = false,
  pending = false,
  t,
}: {
  health: InfrastructureHealth
  stale?: boolean
  pending?: boolean
  t: Translate
}) {
  const { recovery } = health
  const { missingIdentity, records, blocked, verified, reason } = recovery
  const warning = recovery.state === "attention"
  const showIdentity = missingIdentity.length > 0
  const showRecovery = !pending && (records.length > 0 || blocked.length > 0 || !verified)
  if (!showIdentity && (pending || recovery.state === "healthy")) return null

  const Icon = warning ? RiErrorWarningLine : RiQuestionLine
  return (
    <section
      aria-labelledby="recovery-warnings-title"
      className={cn("p-4", warning ? "border border-warning/40 bg-warning/10" : "border border-border bg-muted/30")}
      role="status"
    >
      <div className="flex min-w-0 gap-2">
        <Icon
          className={cn("mt-0.5 size-4 shrink-0", warning ? "text-warning" : "text-muted-foreground")}
          aria-hidden
        />
        <div className="min-w-0 space-y-3">
          <div>
            <h2 id="recovery-warnings-title" className="text-sm font-medium">
              {warning ? t("Recovery needs attention") : t("Replacement recovery")}
              {stale ? <span className="ms-2 text-xs font-normal text-muted-foreground">{t("Stale")}</span> : null}
            </h2>
            {warning ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {t("Disk counts show connectivity, not replacement completion.")}
              </p>
            ) : null}
          </div>
          {showIdentity ? (
            <div className="space-y-1">
              <h3 className="text-sm font-medium">
                {t("Missing drive identity")} · {missingIdentity.length}
              </h3>
              <p className="text-sm text-muted-foreground">
                {t("These drives report as online but have no RustFS UUID.")}
              </p>
              <ul className="space-y-1 text-sm">
                {missingIdentity.map((drive, index) => (
                  <li
                    key={`${drive.server ?? "server"}-${drive.drive ?? "drive"}-${index}`}
                    className="flex flex-wrap gap-x-3 gap-y-1 [overflow-wrap:anywhere]"
                  >
                    <span>
                      <span className="text-muted-foreground">{t("Node")}: </span>
                      <code>{drive.server || t("Unknown")}</code>
                    </span>
                    <span>
                      <span className="text-muted-foreground">{t("Drive")}: </span>
                      <code>{drive.drive || t("Unknown")}</code>
                    </span>
                    {drive.healing ? <span className="text-warning">{t("Healing")}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {showRecovery ? (
            <div className="space-y-2">
              {records.length || blocked.length ? (
                <h3 className="text-sm font-medium">{t("Incomplete replacement recovery")}</h3>
              ) : null}
              {records.length ? (
                <ul className="space-y-2 text-sm">
                  {records.map((record, index) => (
                    <li key={`${record.taskId}-${index}`} className="space-y-1 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          className={cn(
                            "font-medium",
                            record.state === "unrecoverable"
                              ? "text-destructive"
                              : warning
                                ? "text-warning"
                                : "text-muted-foreground",
                          )}
                        >
                          {recoveryStateLabel(record.state, t)}
                        </span>
                        {record.setDiskId ? (
                          <span>
                            <span className="text-muted-foreground">{t("Set")}: </span>
                            <code>{record.setDiskId}</code>
                          </span>
                        ) : null}
                      </div>
                      {record.targetSlots.length ? (
                        <p className="text-xs text-muted-foreground">
                          <span className="me-2">{t("Target slots")}:</span>
                          {record.targetSlots.map((slot, slotIndex) => (
                            <code key={`${slot}-${slotIndex}`} className="me-2 inline-block">
                              {slot}
                            </code>
                          ))}
                        </p>
                      ) : null}
                      {record.reason ? (
                        <p className="text-sm text-muted-foreground">
                          <span className="font-medium text-foreground">{t("Reason")}: </span>
                          {record.reason}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {blocked.length ? (
                <div className="space-y-1">
                  <h4 className="text-sm font-medium">{t("Blocked recovery records")}</h4>
                  <ul className="space-y-1 text-sm">
                    {blocked.map((block, index) => (
                      <li key={`${block.taskId}-${index}`} className="space-y-1 [overflow-wrap:anywhere]">
                        <div className="flex flex-wrap gap-x-2 gap-y-1">
                          {block.setDiskId ? (
                            <span>
                              <span className="text-muted-foreground">{t("Set")}: </span>
                              <code>{block.setDiskId}</code>
                            </span>
                          ) : null}
                          {block.reservesTargets ? (
                            <span className="text-warning">{t("Reserves target slots")}</span>
                          ) : null}
                        </div>
                        {block.reason ? (
                          <p className="text-sm text-muted-foreground">
                            <span className="font-medium text-foreground">{t("Reason")}: </span>
                            {block.reason}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {!verified ? (
                <p className="text-sm text-muted-foreground">
                  {t("Replacement recovery could not be verified.")}
                  {reason ? <span className="ms-1 [overflow-wrap:anywhere]">{reason}</span> : null}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
}
