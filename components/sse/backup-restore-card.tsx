"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiCheckLine } from "@remixicon/react"
import { Alert, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  KmsArchiveBackupRestoreCard,
  type KmsBackupRestoreCardProps,
} from "@/components/sse/archive-backup-restore-card"
import { KmsLocalBackupRestoreCard } from "@/components/sse/local-backup-restore-card"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { useSSE } from "@/hooks/use-sse"
import type { KmsBackupCapabilities } from "@/types/kms"

type Workflow = "local" | "archive"

export function KmsBackupRestoreCard(props: KmsBackupRestoreCardProps) {
  const { t } = useTranslation()
  const { canAction, hasFetchedPolicy } = usePermissions()
  useActionChecks([{ action: "kms:Backup" }, { action: "kms:Restore" }])
  const canBackup = canAction("kms:Backup")
  const canRestore = canAction("kms:Restore")
  const { getKmsLocalBackupCapabilities, getKmsBackupCapabilities } = useSSE()
  const session = React.useMemo(
    () => ({ local: getKmsLocalBackupCapabilities, archive: getKmsBackupCapabilities }),
    [getKmsLocalBackupCapabilities, getKmsBackupCapabilities],
  )
  const [offer, setOffer] = React.useState<{
    session: typeof session
    local: boolean
    archive: boolean
    selected: Workflow
  } | null>(null)
  const [error, setError] = React.useState<typeof session | null>(null)
  const [retry, setRetry] = React.useState(0)
  const refreshWorkflows = () => {
    setError(null)
    setRetry((value) => value + 1)
  }

  React.useEffect(() => {
    if (!hasFetchedPolicy || (!canBackup && !canRestore)) return
    let active = true
    const usable = (methods: KmsBackupCapabilities) =>
      (canBackup && methods.backup && methods.status) ||
      (canRestore && (methods.validateRestore || methods.abortRestore))
    void Promise.all([session.local(), session.archive()]).then(
      ([local, archive]) => {
        if (!active) return
        const localEnabled = usable(local)
        const archiveEnabled = usable(archive)
        setError(null)
        setOffer((previous) => ({
          session,
          local: localEnabled,
          archive: archiveEnabled,
          // A backend refresh must not discard a pending operation. Only the initial choice is automatic.
          selected:
            previous?.session === session
              ? previous.selected
              : localEnabled || (!archiveEnabled && canBackup && local.status)
                ? "local"
                : "archive",
        }))
      },
      () => {
        if (active) setError(session)
      },
    )
    return () => {
      active = false
    }
  }, [session, hasFetchedPolicy, canBackup, canRestore, props.statusKey, props.configKey, retry])

  if (!canBackup && !canRestore) return null
  if (!hasFetchedPolicy || offer?.session !== session) {
    if (error === session)
      return (
        <Alert variant="destructive">
          <AlertTitle>{t("Failed to load KMS backup status")}</AlertTitle>
          <Button type="button" size="sm" variant="outline" onClick={refreshWorkflows}>
            {t("Retry")}
          </Button>
        </Alert>
      )
    return <Spinner role="status" aria-label={t("Loading…")} />
  }

  const renderWorkflowSelector = (blocked: boolean) => {
    const { selected, local, archive } = offer
    if (error === session)
      return (
        <Alert variant="destructive">
          <AlertTitle>{t("Failed to load KMS backup status")}</AlertTitle>
        </Alert>
      )
    if (selected === "local" ? !archive : !local) return null
    return (
      <ToggleGroup
        variant="outline"
        className="max-w-full flex-wrap"
        aria-label={t("KMS Backup & Restore")}
        value={[selected]}
        disabled={blocked}
        onValueChange={([next]) => {
          if (!blocked && ((next === "local" && local) || (next === "archive" && archive)))
            setOffer({ ...offer, selected: next })
        }}
      >
        <ToggleGroupItem value="local" className="min-h-11 sm:min-h-0">
          <span className="size-4" aria-hidden>
            {selected === "local" ? <RiCheckLine /> : null}
          </span>
          {t("Server directory")}
        </ToggleGroupItem>
        <ToggleGroupItem value="archive" className="min-h-11 sm:min-h-0">
          <span className="size-4" aria-hidden>
            {selected === "archive" ? <RiCheckLine /> : null}
          </span>
          {t("ZIP file")}
        </ToggleGroupItem>
      </ToggleGroup>
    )
  }
  const Card = offer.selected === "local" ? KmsLocalBackupRestoreCard : KmsArchiveBackupRestoreCard
  return <Card {...props} renderWorkflowSelector={renderWorkflowSelector} onRefreshWorkflows={refreshWorkflows} />
}
