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
import { useUsers, type UserMfaStatus } from "@/hooks/use-users"
import { buildRoute } from "@/lib/routes"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"

interface UserDetailsProps {
  name: string
  onClose: () => void
  onEdit?: () => void
}

interface UserInfo {
  status?: string
  policyName?: string
  memberOf?: string[]
}

export function UserDetails({ name, onClose, onEdit }: UserDetailsProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { userInfo, canAction, checkAction } = usePermissions()
  const { getUser, getUserMfa, resetUserMfa, listAllUserServiceAccounts } = useUsers()
  const [user, setUser] = useState<UserInfo | null>(null)
  const [mfa, setMfa] = useState<UserMfaStatus | null>(null)
  const [keyCount, setKeyCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [version, setVersion] = useState(0)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const caller = userInfo?.account_name
  const self = name === caller
  const canListKeys = self || canAction("admin:ListServiceAccounts")
  const canReset =
    typeof caller === "string" &&
    caller.length > 0 &&
    !self &&
    canAction("admin:EnableUser") &&
    user &&
    mfa?.enabled &&
    mfa.access_key === name

  useEffect(() => {
    let current = true
    setLoading(true)
    setConfirm(null)
    Promise.allSettled([
      getUser(name),
      getUserMfa(name),
      canListKeys ? listAllUserServiceAccounts(name) : Promise.resolve(null),
    ]).then(([profile, status, keys]) => {
      if (!current) return
      setUser(profile.status === "fulfilled" ? (profile.value as UserInfo | null) : null)
      setMfa(status.status === "fulfilled" ? status.value : null)
      const accounts = keys.status === "fulfilled" ? (keys.value as { accounts?: unknown[] } | null)?.accounts : null
      setKeyCount(Array.isArray(accounts) ? accounts.length : null)
      setLoading(false)
    })
    return () => {
      current = false
    }
  }, [name, getUser, getUserMfa, canListKeys, listAllUserServiceAccounts, version])

  const reset = async () => {
    if (saving || loading || !canReset || confirm !== name) return
    setSaving(true)
    try {
      if (!(await checkAction("admin:GetUser")) || !(await checkAction("admin:EnableUser"))) {
        message.error(t("Access Denied"))
        return
      }
      await resetUserMfa(name)
      setMfa(null)
      setConfirm(null)
      message.success(t("MFA reset successfully"))
      setVersion((v) => v + 1)
    } catch {
      message.error(t("Failed to reset MFA"))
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
              {user ? (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
                  <dt className="text-muted-foreground">{t("Status")}</dt>
                  <dd>
                    {user.status === "enabled"
                      ? t("Enabled")
                      : user.status === "disabled"
                        ? t("Disabled")
                        : t("Unknown")}
                  </dd>
                  <dt className="text-muted-foreground">{t("Policies")}</dt>
                  <dd className="break-all">{user.policyName?.split(",").join(", ") || "—"}</dd>
                  <dt className="text-muted-foreground">{t("Groups")}</dt>
                  <dd className="break-all">{user.memberOf?.join(", ") || "—"}</dd>
                  {canListKeys && (
                    <>
                      <dt className="text-muted-foreground">{t("Access Keys")}</dt>
                      <dd className="tabular-nums">{keyCount ?? t("Unavailable")}</dd>
                    </>
                  )}
                </dl>
              ) : (
                <p role="alert" className="text-sm text-destructive">
                  {t("Failed to get data")}
                </p>
              )}
              <div className="space-y-3 border-t pt-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-medium">{t("Two-factor authentication")}</h3>
                  <span>{!mfa ? t("Unavailable") : mfa.enabled ? t("Enabled") : t("Disabled")}</span>
                </div>
                {mfa?.enabled && (
                  <dl className="grid grid-cols-[auto_1fr] gap-2">
                    {mfa.activated_at && (
                      <>
                        <dt className="text-muted-foreground">{t("Activated at")}</dt>
                        <dd className="text-end">{formatDateTime(mfa.activated_at)}</dd>
                      </>
                    )}
                    <dt className="text-muted-foreground">{t("Recovery codes remaining")}</dt>
                    <dd className="text-end tabular-nums">{mfa.recovery_codes_remaining}</dd>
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
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {canReset && confirm !== null ? (
            <>
              <Button type="button" variant="outline" disabled={saving} onClick={() => setConfirm(null)}>
                {t("Cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={saving || loading || confirm !== name}
                onClick={reset}
              >
                {saving && <Spinner />}
                {t("Reset MFA")}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("Close")}
              </Button>
              {!loading && (!user || !mfa || (canListKeys && keyCount === null)) && (
                <Button type="button" variant="outline" onClick={() => setVersion((v) => v + 1)}>
                  {t("Retry")}
                </Button>
              )}
              {user && onEdit && (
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
