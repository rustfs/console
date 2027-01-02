"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { usePermissions } from "@/hooks/use-permissions"
import { useAdmin } from "@/contexts/api-context"
import { readUserDetailView, validMfaResetReason, type UserDetailView } from "@/lib/user-detail-view"
import { buildRoute } from "@/lib/routes"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"

interface UserDetailsProps {
  name: string
  onClose: () => void
  onEdit?: () => void
}

export function UserDetails({ name, onClose, onEdit }: UserDetailsProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { userInfo, canAction, checkAction, loadAction } = usePermissions()
  const { getUserForView } = useAdmin()
  const [view, setView] = useState<UserDetailView>()
  const loading = !view
  const detail = view?.kind === "detail" ? view.user : undefined
  const mfa = detail?.mfa.value
  const activatedAt = mfa?.activatedAt
  const [version, setVersion] = useState(0)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)
  const caller = userInfo?.account_name
  const self = name === caller
  const canReset =
    typeof caller === "string" &&
    caller.length > 0 &&
    !self &&
    canAction("admin:GetUser") &&
    canAction("admin:EnableUser") &&
    mfa?.enabled &&
    !!detail?.resetMfa
  const validReason = validMfaResetReason(reason)
  const ready = !saving && !loading && canReset && confirm === name && validReason

  function clearConfirmation() {
    setConfirm(null)
    setReason("")
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setView(undefined)
    clearConfirmation()
    const load = async () => {
      if (!self) await loadAction({ action: "admin:EnableUser" })
      signal.throwIfAborted()
      return readUserDetailView(name, { getUserForView }, { canReset: !self && canAction("admin:EnableUser") }, signal)
    }
    void load().then(
      (result) => {
        if (!signal.aborted) setView(result)
      },
      (error) => {
        if (!signal.aborted) setView({ kind: "failed", denied: error?.status === 401 || error?.status === 403 })
      },
    )
    return () => controller.abort()
  }, [name, self, canAction, loadAction, getUserForView, version])

  function sectionLabel(state: string) {
    if (state === "AVAILABLE") return "—"
    if (state === "PERMISSION_DENIED") return t("Access Denied")
    if (state === "UNSUPPORTED") return t("Unsupported")
    if (state === "UNKNOWN") return t("Unknown")
    if (state === "NOT_CONFIGURED") return t("Not configured")
    return t("Unavailable")
  }
  const retry =
    view?.kind === "failed"
      ? !view.denied
      : detail
        ? [detail.policies, detail.groups, detail.keyCount, detail.mfa].some(
            (section) => section.state === "UNAVAILABLE",
          )
        : false

  const reset = async () => {
    if (!ready || !detail?.resetMfa) return
    setSaving(true)
    try {
      if (!(await checkAction("admin:GetUser")) || !(await checkAction("admin:EnableUser"))) {
        message.error(t("Access Denied"))
        return
      }
      await detail.resetMfa(reason)
      setView(undefined)
      clearConfirmation()
      message.success(t("MFA reset successfully"))
      setVersion((v) => v + 1)
    } catch {
      message.error(t("Failed to reset MFA"))
      clearConfirmation()
      setView({ kind: "detail", user: { ...detail, resetMfa: undefined, mfa: { state: "UNAVAILABLE" } } })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !saving) onClose()
      }}
      disablePointerDismissal={saving}
    >
      <DialogContent className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="break-all">{name}</DialogTitle>
        </DialogHeader>
        <DialogBody className="min-h-0 space-y-5 overflow-y-auto overscroll-contain" aria-busy={loading || saving}>
          {loading ? (
            <p className="flex items-center gap-2 text-muted-foreground" role="status">
              <Spinner />
              {t("Loading…")}
            </p>
          ) : (
            <>
              {detail ? (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
                  <dt className="text-muted-foreground">{t("Status")}</dt>
                  <dd>
                    {detail.status === "enabled"
                      ? t("Enabled")
                      : detail.status === "disabled"
                        ? t("Disabled")
                        : t("Unknown")}
                  </dd>
                  <dt className="text-muted-foreground">{t("Policies")}</dt>
                  <dd className="break-all">
                    {detail.policies.value?.join(", ") || sectionLabel(detail.policies.state)}
                  </dd>
                  <dt className="text-muted-foreground">{t("Groups")}</dt>
                  <dd className="break-all">{detail.groups.value?.join(", ") || sectionLabel(detail.groups.state)}</dd>
                  <dt className="text-muted-foreground">{t("Access Keys")}</dt>
                  <dd className="tabular-nums">{detail.keyCount.value ?? sectionLabel(detail.keyCount.state)}</dd>
                </dl>
              ) : (
                <p role="alert" className="text-sm text-destructive">
                  {view?.kind === "failed" && view.denied ? t("Access Denied") : t("Failed to get data")}
                </p>
              )}
              {view?.kind !== "failed" && (
                <div className="space-y-3 border-t pt-4 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-medium">{t("Two-factor authentication")}</h3>
                    <span>
                      {!mfa
                        ? detail
                          ? sectionLabel(detail.mfa.state)
                          : t("Unavailable")
                        : mfa.enabled
                          ? t("Enabled")
                          : t("Disabled")}
                    </span>
                  </div>
                  {mfa?.enabled && activatedAt && (
                    <dl className="grid grid-cols-[auto_1fr] gap-2">
                      <dt className="text-muted-foreground">{t("Activated at")}</dt>
                      <dd className="text-end">{formatDateTime(activatedAt)}</dd>
                    </dl>
                  )}
                  {self && (
                    <Link href={buildRoute("/account/security")} className="underline underline-offset-4">
                      {t("Account Security")}
                    </Link>
                  )}
                  {canReset &&
                    (confirm === null ? (
                      <Button type="button" variant="outline" onClick={() => setConfirm("")}>
                        {t("Reset MFA")}
                      </Button>
                    ) : (
                      <Field>
                        <p role="alert" className="text-destructive">
                          {t(
                            "Resetting MFA invalidates the authenticator and all recovery codes. The user must set up MFA again.",
                          )}
                        </p>
                        {detail?.resetMfa && (
                          <>
                            <FieldLabel htmlFor="reset-mfa-reason">
                              {t("Reason")} ({t("Required")})
                            </FieldLabel>
                            <Input
                              id="reset-mfa-reason"
                              autoComplete="off"
                              required
                              spellCheck={false}
                              value={reason}
                              onChange={(event) => setReason(event.target.value)}
                              aria-invalid={reason.length > 0 && !validReason}
                              aria-describedby="reset-mfa-limit"
                              disabled={saving}
                            />
                            <p id="reset-mfa-limit" className="text-xs text-muted-foreground tabular-nums">
                              {new TextEncoder().encode(reason).length} / 512 B
                            </p>
                          </>
                        )}
                        <FieldLabel htmlFor="confirm-reset-mfa" className="break-all">
                          {t("Type {name} to confirm", { name })}
                        </FieldLabel>
                        <Input
                          id="confirm-reset-mfa"
                          autoComplete="off"
                          spellCheck={false}
                          value={confirm}
                          onChange={(event) => setConfirm(event.target.value)}
                          disabled={saving}
                        />
                      </Field>
                    ))}
                </div>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {canReset && confirm !== null ? (
            <>
              <Button type="button" variant="outline" disabled={saving} onClick={clearConfirmation}>
                {t("Cancel")}
              </Button>
              <Button type="button" variant="destructive" disabled={!ready} onClick={reset}>
                {saving && <Spinner />}
                {t("Reset MFA")}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("Close")}
              </Button>
              {retry && (
                <Button type="button" variant="outline" onClick={() => setVersion((v) => v + 1)}>
                  {t("Retry")}
                </Button>
              )}
              {detail && onEdit && (
                <Button type="button" onClick={onEdit}>
                  {t("Edit")}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
