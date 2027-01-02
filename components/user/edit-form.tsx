"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryOptions } from "@/hooks/use-directory-options"
import { useIamActions } from "@/hooks/use-iam-actions"
import { IamActionsError } from "@/components/iam-actions-error"
import type { UserStatusEditor } from "@/lib/admin-client"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { useMessage } from "@/lib/feedback/message"
import { isSecretKeyValid } from "@/lib/secret-key"
import { userKeyCreationCapability } from "@/lib/user-service-account-api"
import { getAvailableUserEditTabs } from "@/lib/user-edit-tabs"
import { UserEditSecretKey } from "./edit/secret-key"
import { UserEditGroups } from "./edit/groups"
import { UserEditPolicies } from "./edit/policies"
import { UserEditAccessKeys } from "./edit/access-keys"

interface UserRow {
  accessKey: string
  policyName?: string
  policy?: string[]
  status?: string
  memberOf?: string[]
  updatedAt?: string
  [key: string]: unknown
}

interface UserEditFormProps {
  canDisable: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  row: UserRow | null
  onSuccess: () => void
}

interface UserDetail {
  policies?: string[]
  memberOf?: string[]
  policyName?: string
  status?: string
}

export function UserEditForm({ open, onOpenChange, row, onSuccess, canDisable }: UserEditFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const admin = useAdmin()
  const { getUserForEdit } = admin
  const { has, hasFeature, retry: retryActions, loading: discovering } = useIamActions(open)
  const { canAction, checkAction, mayCapability, userInfo } = usePermissions()
  useActionChecks([
    { action: "admin:GetUser" },
    { action: "admin:CreateUser" },
    { action: "admin:EnableUser" },
    { action: "admin:AddUserToGroup" },
    { action: "admin:RemoveUserFromGroup" },
    { action: "admin:ListGroups" },
    { action: "admin:ListUserPolicies" },
    { action: "admin:ListServiceAccounts" },
    { action: "admin:CreateServiceAccountForUser" },
    { action: "admin:AttachUserOrGroupPolicy" },
    { action: "admin:CreateServiceAccount" },
    { action: "admin:UpdateServiceAccount" },
    { action: "admin:RemoveServiceAccount" },
  ])
  const canChangeSecret = has("ResetUserSecret") && canAction("admin:CreateUser")
  const canEditAccount =
    has("GetUser", "DETAIL") &&
    canAction("admin:GetUser") &&
    (canChangeSecret || (has("EnableUser") && canAction("admin:EnableUser")) || canDisable)
  const canListGroups = has("ListGroups") && canAction("admin:ListGroups")
  const canAddGroup = canListGroups && canAction("admin:AddUserToGroup")
  const canRemoveGroup = canAction("admin:RemoveUserFromGroup")
  const hasGroupPermission =
    has("SetUserAccess") &&
    !hasFeature?.("USER_ACCESS_POLICIES_ONLY") &&
    has("GetUser", "DETAIL") &&
    canAction("admin:GetUser") &&
    (canAddGroup || canRemoveGroup)
  const canEditPolicies =
    has("SetUserAccess") &&
    has("GetUser", "DETAIL") &&
    has("ListPolicies") &&
    canAction("admin:GetUser") &&
    canAction("admin:AttachUserOrGroupPolicy") &&
    canAction("admin:ListUserPolicies")
  const canManageAccessKeys =
    !!row &&
    ((has("ListServiceAccounts") &&
      (row.accessKey === userInfo?.account_name || canAction("admin:ListServiceAccounts"))) ||
      ((has("CreateServiceAccount") || has("IssueServiceAccount")) &&
        mayCapability(userKeyCreationCapability(row.accessKey, userInfo?.account_name))))

  const [user, setUser] = React.useState<{
    accessKey: string
    memberOf: string[]
    policy: string[]
    status: string
  }>({
    accessKey: "",
    memberOf: [],
    policy: [],
    status: "enabled",
  })
  const [originalPolicies, setOriginalPolicies] = React.useState<string[]>([])
  const [groupUnavailable, setGroupUnavailable] = React.useState(false)
  const [policyUnavailable, setPolicyUnavailable] = React.useState(false)
  const [originalMemberOf, setOriginalMemberOf] = React.useState<string[]>([])
  const [secretKey, setSecretKey] = React.useState("")
  const [errors, setErrors] = React.useState({ secretKey: "" })
  const [selectedTab, setActiveTab] = React.useState("")
  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState("")
  const [loadVersion, setLoadVersion] = React.useState(0)
  const [loadedAccessKey, setLoadedAccessKey] = React.useState("")
  const [originalStatus, setOriginalStatus] = React.useState("enabled")
  const [submitting, setSubmitting] = React.useState(false)

  const conditionalUser = React.useRef<{ name: string; reset: boolean; access: boolean } | undefined>(undefined)
  const [editor, setEditor] = React.useState<UserStatusEditor>()
  const canAssignGroups = hasGroupPermission && !!editor?.access && !editor.access.policiesOnly
  const [statusError, setStatusError] = React.useState("")
  const statusBoolean = user.status === "enabled"
  const statusChanged = user.status !== originalStatus
  const separateStatus = !!editor && statusChanged
  const policiesChanged =
    canEditPolicies &&
    (user.policy.length !== originalPolicies.length || user.policy.some((policy) => !originalPolicies.includes(policy)))
  const removedGroups = canAssignGroups ? originalMemberOf.filter((group) => !user.memberOf.includes(group)) : []
  const addedGroups = canAssignGroups ? user.memberOf.filter((group) => !originalMemberOf.includes(group)) : []
  const separateAccess = !!editor?.access && (policiesChanged || addedGroups.length > 0 || removedGroups.length > 0)
  const separateSecret = (!!editor?.resetSecret || !!editor?.access) && !!secretKey
  const canRotateSecret =
    canChangeSecret &&
    !!editor?.resetSecret &&
    !separateAccess &&
    user.accessKey !== userInfo?.account_name &&
    !policiesChanged &&
    !removedGroups.length &&
    !addedGroups.length
  const statusAction = originalStatus === "enabled" ? "admin:DisableUser" : "admin:EnableUser"
  const canChangeStatus =
    canAction(statusAction) &&
    !!editor?.canToggle &&
    !secretKey &&
    !policiesChanged &&
    !removedGroups.length &&
    !addedGroups.length &&
    !statusError
  const isCurrentUserLoaded = loadedAccessKey === user.accessKey && user.accessKey === row?.accessKey
  const availableTabs = getAvailableUserEditTabs({
    canEditAccount,
    canAssignGroups,
    canEditPolicies,
    canManageAccessKeys,
  })
  const activeTab = availableTabs.find((tab) => tab === selectedTab) ?? availableTabs[0] ?? "account"

  React.useEffect(() => {
    if (!open || conditionalUser.current?.name !== row?.accessKey) conditionalUser.current = undefined
    if (!open || !row?.accessKey) return

    let cancelled = false
    const targetAccessKey = row.accessKey
    setEditor(undefined)
    setStatusError("")
    const initialPolicy = Array.isArray(row.policy)
      ? row.policy
      : ((row.policyName as string | undefined)?.split(",").filter(Boolean) ?? [])
    const initialMemberOf = (row.memberOf as string[] | undefined) ?? []
    const initialStatus = (row.status as string) ?? "enabled"

    setUser({
      accessKey: targetAccessKey,
      memberOf: initialMemberOf,
      policy: initialPolicy,
      status: initialStatus,
    })
    setOriginalMemberOf(initialMemberOf)
    setOriginalStatus(initialStatus)
    setSecretKey("")
    setErrors({ secretKey: "" })
    setActiveTab("")
    setLoadedAccessKey("")
    setLoadError("")
    setLoading(true)

    const needsUserDetail = canEditAccount || hasGroupPermission || canEditPolicies
    const loadUser = async () => {
      if (!needsUserDetail) return null
      if (getUserForEdit) {
        const pinned = conditionalUser.current
        try {
          const snapshot = await getUserForEdit(targetAccessKey, !!pinned)
          if (cancelled) return null
          if (pinned?.reset && !snapshot?.editor.resetSecret) throw new Error(t("Failed to get data"))
          if (pinned?.access && !snapshot?.editor.access) throw new Error(t("Failed to get data"))
          if (snapshot) {
            conditionalUser.current = {
              name: targetAccessKey,
              reset: !!snapshot.editor.resetSecret,
              access: !!snapshot.editor.access,
            }
            return snapshot
          }
        } catch (error) {
          if (!cancelled) conditionalUser.current = pinned ?? { name: targetAccessKey, reset: false, access: false }
          throw error
        }
      }
      throw new Error(t("Failed to get data"))
    }
    loadUser()
      .then((latest) => {
        if (cancelled) return
        if (needsUserDetail && !latest?.user) throw new Error(t("Failed to get data"))
        setEditor(latest?.editor)
        const latestInfo = (latest?.user ?? {}) as UserDetail
        const latestMemberOf = latestInfo.memberOf ?? []
        const directPolicies = latestInfo.policies ?? latestInfo.policyName?.split(",").filter(Boolean) ?? []
        setOriginalPolicies(directPolicies)
        const unavailable = !latest?.editor?.access?.save
        setGroupUnavailable(unavailable || (!!latest?.editor && !latestInfo.memberOf))
        setPolicyUnavailable(unavailable || (!!latest?.editor && !latestInfo.policies))
        const latestStatus = latestInfo.status ?? initialStatus

        setUser({
          accessKey: targetAccessKey,
          memberOf: latestMemberOf,
          policy: directPolicies,
          status: latestStatus,
        })
        setOriginalMemberOf(latestMemberOf)
        setOriginalStatus(latestStatus)
        setLoadedAccessKey(targetAccessKey)
      })
      .catch((error) => {
        if (cancelled) return
        const reason = (error as Error)?.message || t("Failed to get data")
        setLoadError(reason)
        message.error(reason)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [hasGroupPermission, canEditAccount, canEditPolicies, getUserForEdit, loadVersion, message, open, row, t])

  const groupOptions = useDirectoryOptions(admin.listGroups, {
    enabled: open && isCurrentUserLoaded && canAssignGroups && !groupUnavailable,
    owner: row?.accessKey,
    known: canListGroups ? undefined : originalMemberOf,
  })
  const policyOptions = useDirectoryOptions(admin.listPolicies, {
    enabled: open && isCurrentUserLoaded && canEditPolicies && !policyUnavailable,
    owner: row?.accessKey,
  })

  const validate = () => {
    const newErrors = { secretKey: "" }
    if (secretKey && !isSecretKeyValid(secretKey)) {
      newErrors.secretKey = t("Password must be at least 8 bytes")
    }
    setErrors(newErrors)
    return !newErrors.secretKey
  }

  const handleStatusChange = (checked: boolean) => {
    if (!canEditAccount || !canChangeStatus || !isCurrentUserLoaded || loading || loadError || submitting) return
    setUser((current) => ({ ...current, status: checked ? "enabled" : "disabled" }))
  }

  const submitForm = async () => {
    if (!user.accessKey || !isCurrentUserLoaded || loading || loadError || submitting || statusError) return
    if (!validate()) {
      message.error(t("Please fill in the correct format"))
      return
    }

    setSubmitting(true)
    try {
      if (secretKey && (!canRotateSecret || !(await checkAction("admin:CreateUser"))))
        throw new Error(t("Access Denied"))
      if (statusChanged && (!canChangeStatus || !(await checkAction(statusAction)))) throw new Error(t("Access Denied"))
      if (policiesChanged && !(await checkAction("admin:AttachUserOrGroupPolicy"))) throw new Error(t("Access Denied"))
      if (addedGroups.length && !(await checkAction("admin:AddUserToGroup"))) throw new Error(t("Access Denied"))
      if (removedGroups.length && !(await checkAction("admin:RemoveUserFromGroup"))) throw new Error(t("Access Denied"))
      if (separateAccess) {
        if (
          !editor?.access?.save ||
          secretKey ||
          statusChanged ||
          (policiesChanged && policyUnavailable) ||
          ((addedGroups.length || removedGroups.length) && groupUnavailable)
        )
          throw new Error(t("Edit Failed"))
        await editor.access.save({
          ...(policiesChanged && { policies: user.policy }),
          addGroups: addedGroups,
          removeGroups: removedGroups,
        })
        message.success(t("Edit Success"))
        onOpenChange(false)
        onSuccess()
        return
      }
      if (separateSecret && editor?.resetSecret) {
        const revoked = await editor.resetSecret(secretKey)
        setSecretKey("")
        if (revoked) message.success(t("Edit Success"))
        else message.warning(t("Password changed. Session revocation could not be confirmed."))
        onOpenChange(false)
        onSuccess()
        return
      }
      if (!statusChanged || !editor?.canToggle) return
      await editor.toggleStatus()
      setOriginalStatus(user.status)
      message.success(t("Edit Success"))
      onOpenChange(false)
      onSuccess()
    } catch (error) {
      if (separateStatus || separateSecret || separateAccess) {
        if (separateSecret) setSecretKey("")
        if (!separateAccess) setActiveTab("account")
        const rejected = error as { status?: number; reason?: string }
        setStatusError(
          rejected.status === 409 && rejected.reason === "ETAG_MISMATCH"
            ? t("Configuration changed. Refresh and try again.")
            : rejected.status === 403
              ? t("Access Denied")
              : separateSecret || separateAccess
                ? t("Edit Failed")
                : (error as Error)?.message || t("Edit Failed"),
        )
      } else message.error((error as Error)?.message || t("Edit Failed"))
    } finally {
      setSubmitting(false)
    }
  }

  const closeModal = () => onOpenChange(false)
  const handleOpenChange = (nextOpen: boolean) => {
    if (!submitting || nextOpen) onOpenChange(nextOpen)
  }
  const isAccessKeysTab = activeTab === "access-keys"

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent
        className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-5xl"
        aria-busy={discovering || loading || submitting}
      >
        <DialogHeader>
          <DialogTitle>{row?.accessKey || t("Account")}</DialogTitle>
        </DialogHeader>

        <DialogBody className="min-h-0 overflow-y-auto overscroll-contain">
          {retryActions && <IamActionsError onRetry={retryActions} />}
          {discovering || loading ? (
            <div
              className="flex min-h-72 items-center justify-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner className="size-4" />
              {t("Loading…")}
            </div>
          ) : loadError ? (
            <div
              className="flex min-h-72 flex-col items-center justify-center gap-3 border border-dashed p-6 text-center"
              role="alert"
            >
              <p className="max-w-md text-sm text-destructive">{loadError}</p>
              <Button type="button" variant="outline" onClick={() => setLoadVersion((current) => current + 1)}>
                <RiRefreshLine className="size-4" aria-hidden />
                {t("Refresh")}
              </Button>
            </div>
          ) : isCurrentUserLoaded ? (
            <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-col gap-4">
              <TabsList className="justify-start overflow-x-auto overflow-y-hidden">
                {canEditAccount ? <TabsTrigger value="account">{t("Account")}</TabsTrigger> : null}
                {canAssignGroups ? <TabsTrigger value="groups">{t("Groups")}</TabsTrigger> : null}
                {canEditPolicies ? <TabsTrigger value="policy">{t("Policies")}</TabsTrigger> : null}
                {canManageAccessKeys ? <TabsTrigger value="access-keys">{t("Access Keys")}</TabsTrigger> : null}
              </TabsList>

              {statusError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive"
                >
                  {statusError}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setLoadVersion((version) => version + 1)}
                  >
                    <RiRefreshLine className="size-4" aria-hidden />
                    {t("Refresh")}
                  </Button>
                </div>
              )}

              {canEditAccount ? (
                <TabsContent value="account" className="mt-0 space-y-4">
                  <div className="flex items-center justify-start gap-2 border px-3 py-2">
                    <label htmlFor="edit-user-status" className="text-sm text-muted-foreground">
                      {t("Status")}
                    </label>
                    <Switch
                      id="edit-user-status"
                      checked={statusBoolean}
                      onCheckedChange={handleStatusChange}
                      disabled={!canChangeStatus || loading || submitting}
                    />
                  </div>
                  <UserEditSecretKey
                    value={secretKey}
                    error={errors.secretKey}
                    disabled={!canRotateSecret || loading || submitting || separateStatus || !!statusError}
                    onChange={setSecretKey}
                  />
                </TabsContent>
              ) : null}

              {canAssignGroups ? (
                <TabsContent value="groups" className="mt-0">
                  {groupUnavailable && (
                    <p role="alert" className="text-sm text-destructive">
                      {t("Failed to get data")}
                    </p>
                  )}
                  <UserEditGroups
                    value={user.memberOf}
                    {...groupOptions}
                    disabled={
                      loading || submitting || groupUnavailable || separateStatus || separateSecret || !!statusError
                    }
                    isDisabled={(name) => (originalMemberOf.includes(name) ? !canRemoveGroup : !canAddGroup)}
                    onChange={(memberOf) => setUser((prev) => ({ ...prev, memberOf }))}
                  />
                </TabsContent>
              ) : null}

              {canEditPolicies ? (
                <TabsContent value="policy" className="mt-0">
                  {policyUnavailable && (
                    <p role="alert" className="text-sm text-destructive">
                      {t("Failed to get data")}
                    </p>
                  )}
                  <UserEditPolicies
                    value={user.policy}
                    {...policyOptions}
                    disabled={
                      loading || submitting || policyUnavailable || separateStatus || separateSecret || !!statusError
                    }
                    onChange={(policy) => setUser((prev) => ({ ...prev, policy }))}
                  />
                </TabsContent>
              ) : null}

              {canManageAccessKeys ? (
                <TabsContent value="access-keys" className="mt-0">
                  <UserEditAccessKeys userName={user.accessKey} />
                </TabsContent>
              ) : null}
            </Tabs>
          ) : null}
        </DialogBody>

        <DialogFooter>
          <Button variant="outline" onClick={closeModal} disabled={submitting}>
            {isAccessKeysTab ? t("Close") : t("Cancel")}
          </Button>
          {!isAccessKeysTab && !loadError ? (
            <Button
              onClick={submitForm}
              disabled={loading || submitting || !!statusError || availableTabs.length === 0 || !isCurrentUserLoaded}
            >
              {submitting ? <Spinner className="size-4" /> : null}
              <span>{separateStatus ? (statusBoolean ? t("Enable") : t("Disable")) : t("Submit")}</span>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
