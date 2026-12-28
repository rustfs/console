"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { useTiers } from "@/hooks/use-tiers"
import { useMessage } from "@/lib/feedback/message"
import {
  canRetryTierDeletion,
  isTierDeletionUnsupported,
  parseTierCleanupRetry,
  parseTierDeletionCheck,
  tierDeletionReasonKeys,
  type TierDeletionCheck,
} from "@/lib/tier-deletion"
import {
  TierChangeError,
  tierChangeMessage,
  tierWriteUnconfirmed,
  type TierDeletionConfirmation,
} from "@/lib/admin-tier-changes"

interface TierDeletionDialogProps {
  tierName: string
  etag?: string
  initialConfirmation?: TierDeletionConfirmation
  originalError: string
  initialCheck?: TierDeletionCheck | null
  onClose: () => void
  onDeleted: () => void
}

export function TierDeletionDialog({
  tierName,
  etag,
  initialConfirmation,
  originalError,
  initialCheck,
  onClose,
  onDeleted,
}: TierDeletionDialogProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:ListTier" }, { action: "admin:SetTier" }])
  const canReadTier = canAction("admin:ListTier")
  const canManageTier = canAction("admin:SetTier")
  const { checkTierDeletion, retryTierCleanup, removeTiers } = useTiers()
  const [check, setCheck] = React.useState<TierDeletionCheck | null>(null)
  const [error, setError] = React.useState("")
  const [retryStatus, setRetryStatus] = React.useState("")
  const [busy, setBusy] = React.useState(true)
  const [deleteError, setDeleteError] = React.useState(originalError)
  const [confirmation, setConfirmation] = React.useState(initialConfirmation)
  const [cleanupConfirmation, setCleanupConfirmation] = React.useState<TierDeletionConfirmation>()
  const generation = React.useRef(0)
  const pending = React.useRef(false)

  const runCheck = React.useCallback(async () => {
    if (pending.current) return
    pending.current = true
    const request = generation.current
    setBusy(true)
    setError("")
    setCheck(null)
    try {
      if (!(await checkAction("admin:ListTier"))) throw new Error(t("Access Denied"))
      if (request !== generation.current) return
      const response = await checkTierDeletion(tierName)
      if (request !== generation.current) return
      const result = parseTierDeletionCheck(response, tierName)
      setCheck(result)
      if (!result)
        setError(t("The server returned an unrecognized diagnosis. The original deletion error still applies."))
    } catch (caught) {
      if (request !== generation.current) return
      setError(
        isTierDeletionUnsupported(caught)
          ? t("This server does not support tier deletion diagnostics. The original deletion error still applies.")
          : (caught as Error).message || t("Unable to check tier deletion. Recheck to try again."),
      )
    } finally {
      if (request === generation.current) {
        pending.current = false
        setBusy(false)
      }
    }
  }, [checkAction, checkTierDeletion, tierName, t])

  const startInitialCheck = React.useEffectEvent(() => {
    if (initialConfirmation) {
      setBusy(false)
      return
    }
    if (initialCheck !== undefined) {
      setCheck(initialCheck)
      setBusy(false)
      setError(initialCheck ? "" : t("The deletion check was incomplete. Recheck before deleting."))
    } else void runCheck()
  })

  React.useEffect(() => {
    pending.current = false
    setRetryStatus("")
    setDeleteError(originalError)
    setConfirmation(initialConfirmation)
    setCleanupConfirmation(undefined)
    startInitialCheck()
    return () => {
      generation.current += 1
    }
  }, [tierName, originalError, initialCheck, initialConfirmation, etag])

  const retryCleanup = async () => {
    if (pending.current || !check?.reasons.includes("CLEANUP_PENDING") || check.retryCleanup === null) return
    pending.current = true
    const request = generation.current
    setBusy(true)
    setError("")
    setRetryStatus("")
    try {
      if (!(await checkAction("admin:SetTier"))) throw new Error(t("Access Denied"))
      if (request !== generation.current) return
      let truncated = false
      if (check.retryCleanup) {
        const result = cleanupConfirmation ? await cleanupConfirmation.refresh() : await check.retryCleanup()
        if (request !== generation.current) return
        if (result !== true) {
          if (result) setCleanupConfirmation(result)
          setError(t(tierWriteUnconfirmed))
          return
        }
        setCleanupConfirmation(undefined)
      } else {
        const response = parseTierCleanupRetry(await retryTierCleanup(tierName), tierName)
        if (request !== generation.current) return
        if (response.status !== "accepted") {
          setRetryStatus(
            response.status === "busy"
              ? t("Cleanup retry was deferred because the lock could not be acquired. Try again later.")
              : t("The server returned an unknown cleanup retry status. Recheck before taking further action."),
          )
          return
        }
        truncated = response.scanTruncated
      }
      setCheck(null)
      setRetryStatus(
        t(
          "A limited object cleanup retry pass was accepted. Cleanup may still be pending. Recheck, then retry deletion.",
        ) + (truncated ? ` ${t("The scan reached a limit; additional cleanup may remain.")}` : ""),
      )
    } catch (caught) {
      if (request !== generation.current) return
      if (check.retryCleanup) {
        if (caught instanceof TierChangeError) {
          setCheck(null)
          setCleanupConfirmation(undefined)
        }
        setError(tierChangeMessage(caught, "Object cleanup retry failed. Try again later.", t))
        return
      }
      setError(
        isTierDeletionUnsupported(caught)
          ? t("This server does not support object cleanup retry. Background recovery continues automatically.")
          : (caught as Error).message || t("Object cleanup retry failed. Try again later."),
      )
    } finally {
      if (request === generation.current) {
        pending.current = false
        setBusy(false)
      }
    }
  }

  const retryDelete = async () => {
    if (pending.current || (!confirmation && !canRetryTierDeletion(check))) return
    pending.current = true
    const request = generation.current
    setBusy(true)
    setError("")
    try {
      if (!(await checkAction("admin:SetTier"))) throw new Error(t("Access Denied"))
      if (confirmation) {
        if (!(await confirmation.refresh())) return
      } else {
        const receipt = await removeTiers(tierName, etag)
        if (request !== generation.current) return
        if (receipt) {
          setConfirmation(receipt)
          setDeleteError("")
          setCheck(null)
          setRetryStatus("")
          return
        }
      }
      if (request !== generation.current) return
      message.success(t("Delete Success"))
      onDeleted()
      onClose()
    } catch (caught) {
      if (request !== generation.current) return
      setDeleteError(tierChangeMessage(caught, "Delete Failed", t))
      if (caught instanceof TierChangeError) setConfirmation(undefined)
      setCheck(null)
      setRetryStatus("")
    } finally {
      if (request === generation.current) {
        pending.current = false
        setBusy(false)
      }
    }
  }

  return (
    <Dialog
      open
      disablePointerDismissal={busy}
      onOpenChange={(open) => {
        if (!open && !pending.current) onClose()
      }}
    >
      <DialogContent className="sm:max-w-xl" aria-busy={busy}>
        <DialogHeader>
          <DialogTitle>{t("Tier deletion check")}</DialogTitle>
          <DialogDescription className="break-all">{tierName}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {deleteError && (
            <Alert variant="destructive" role="alert">
              <AlertTitle>{t("Delete Failed")}</AlertTitle>
              <AlertDescription className="break-words">{deleteError}</AlertDescription>
            </Alert>
          )}
          <div role="status" aria-live="polite" className="space-y-3 text-sm">
            {busy ? <p>{t("Checking or submitting request…")}</p> : null}
            {confirmation && <p>{t(tierWriteUnconfirmed)}</p>}
            {check ? (
              <>
                {canRetryTierDeletion(check) ? (
                  <p>
                    {deleteError && canManageTier
                      ? t(
                          "No local blockers were found in this check. Retry deletion to ask the server to remove the tier configuration.",
                        )
                      : t("No local deletion blockers were found.")}
                  </p>
                ) : (
                  <>
                    <p className="font-medium">{t("Observed deletion blocker")}</p>
                    <ul className="list-disc space-y-2 ps-5">
                      {(check.reasons.length ? check.reasons : ["PROOF_INCOMPLETE"]).map((kind, index) => (
                        <li key={`${kind}-${index}`}>
                          {t(
                            Object.hasOwn(tierDeletionReasonKeys, kind)
                              ? tierDeletionReasonKeys[kind]
                              : "The server reported an unrecognized blocker. The original deletion error still applies.",
                          )}
                        </li>
                      ))}
                    </ul>
                    <p className="text-muted-foreground">
                      {t(
                        "The check may stop after the first blocker. Other blockers may remain; recheck after resolving it.",
                      )}
                    </p>
                  </>
                )}
              </>
            ) : null}
            {retryStatus ? <p>{retryStatus}</p> : null}
          </div>
          {error ? (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {t(
              "Remote storage reachability was not checked. The final deletion request always decides whether deletion is safe.",
            )}
          </p>
          {check?.reasons.includes("CLEANUP_PENDING") && check.retryCleanup !== null ? (
            <p className="text-sm text-muted-foreground">
              {t(
                "Retry runs a limited pass for free-version object cleanup on this tier. It does not complete all recovery work or delete the tier. Automatic background recovery continues.",
              )}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="sm:flex-wrap">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t("Close")}
          </Button>
          {confirmation || cleanupConfirmation ? (
            <Button
              type="button"
              variant="outline"
              disabled={!canManageTier || busy}
              onClick={() => void (cleanupConfirmation ? retryCleanup() : retryDelete())}
            >
              {t("Refresh Status")}
            </Button>
          ) : (
            <Button type="button" variant="outline" disabled={!canReadTier || busy} onClick={() => void runCheck()}>
              {t("Recheck")}
            </Button>
          )}
          {check?.reasons.includes("CLEANUP_PENDING") && check.retryCleanup !== null && !cleanupConfirmation ? (
            <Button type="button" disabled={!canManageTier || busy} onClick={() => void retryCleanup()}>
              {t("Retry object cleanup")}
            </Button>
          ) : null}
          {canRetryTierDeletion(check) && canManageTier && deleteError ? (
            <Button
              type="button"
              variant="destructive"
              disabled={!canManageTier || busy}
              onClick={() => void retryDelete()}
            >
              {t("Retry deletion")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
