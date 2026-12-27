"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useUsers } from "@/hooks/use-users"
import type { UserStatusEditor } from "@/lib/admin-client"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { usePolicies } from "@/hooks/use-policies"
import { useGroups } from "@/hooks/use-groups"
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
  const { getUser, getUserForEdit, changeUserStatus, createUser } = useUsers()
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
  const { listPolicies, setUserOrGroupPolicy } = usePolicies()
  const { listGroup, updateGroupMembers } = useGroups()
  const canChangeSecret = canAction("admin:CreateUser")
  const canEditAccount = canAction("admin:GetUser") && (canChangeSecret || canAction("admin:EnableUser") || canDisable)
  const canListGroups = canAction("admin:ListGroups")
  const canAddGroup = canListGroups && canAction("admin:AddUserToGroup")
  const canRemoveGroup = canAction("admin:RemoveUserFromGroup")
  const canAssignGroups = canAction("admin:GetUser") && (canAddGroup || canRemoveGroup)
  const canEditPolicies =
    canAction("admin:GetUser") && canAction("admin:AttachUserOrGroupPolicy") && canAction("admin:ListUserPolicies")
  const canManageAccessKeys =
    !!row &&
    (row.accessKey === userInfo?.account_name ||
      canAction("admin:ListServiceAccounts") ||
      mayCapability(userKeyCreationCapability(row.accessKey, userInfo?.account_name)))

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
  const [groupsList, setGroupsList] = React.useState<{ label: string; value: string }[]>([])
  const [policiesList, setPoliciesList] = React.useState<{ label: string; value: string }[]>([])
  const [activeTab, setActiveTab] = React.useState("account")
  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState("")
  const [loadVersion, setLoadVersion] = React.useState(0)
  const [loadedAccessKey, setLoadedAccessKey] = React.useState("")
  const [originalStatus, setOriginalStatus] = React.useState("enabled")
  const [submitting, setSubmitting] = React.useState(false)

  const conditionalUser = React.useRef<{ name: string; reset: boolean; access: boolean } | undefined>(undefined)
  const [editor, setEditor] = React.useState<UserStatusEditor>()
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
    !separateAccess &&
    (!editor?.resetSecret ||
      (user.accessKey !== userInfo?.account_name && !policiesChanged && !removedGroups.length && !addedGroups.length))
  // The released v3 handler uses EnableUser for either direction.
  const statusAction =
    editor && !editor.accessOnly && originalStatus === "enabled" ? "admin:DisableUser" : "admin:EnableUser"
  const canChangeStatus =
    canAction(statusAction) &&
    (!editor ||
      ((editor.accessOnly || editor.canToggle) &&
        !secretKey &&
        !policiesChanged &&
        !removedGroups.length &&
        !addedGroups.length &&
        !statusError))
  const isCurrentUserLoaded = loadedAccessKey === user.accessKey && user.accessKey === row?.accessKey
  const availableTabs = React.useMemo(() => {
    return getAvailableUserEditTabs({
      canEditAccount,
      canAssignGroups,
      canEditPolicies,
      canManageAccessKeys,
    })
  }, [canAssignGroups, canEditAccount, canEditPolicies, canManageAccessKeys])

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
    setActiveTab(availableTabs[0] ?? "account")
    setGroupsList([])
    setPoliciesList([])
    setLoadedAccessKey("")
    setLoadError("")
    setLoading(true)

    const needsUserDetail = canEditAccount || canAssignGroups || canEditPolicies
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
      return { user: await getUser(targetAccessKey), editor: undefined }
    }
    Promise.all([
      loadUser(),
      canAssignGroups && canListGroups ? listGroup().catch(() => null) : Promise.resolve([]),
      canEditPolicies ? listPolicies().catch(() => null) : Promise.resolve({}),
    ])
      .then(([latest, groups, policies]) => {
        if (cancelled) return
        if (needsUserDetail && !latest?.user) throw new Error(t("Failed to get data"))
        setEditor(latest?.editor)
        const latestInfo = (latest?.user ?? {}) as UserDetail
        const latestMemberOf = latestInfo.memberOf ?? []
        const directPolicies = latestInfo.policies ?? latestInfo.policyName?.split(",").filter(Boolean) ?? []
        setOriginalPolicies(directPolicies)
        const unavailable = !!latest?.editor?.access && !latest.editor.access.save
        setGroupUnavailable(unavailable || !Array.isArray(groups) || (!!latest?.editor && !latestInfo.memberOf))
        setPolicyUnavailable(unavailable || !policies || (!!latest?.editor && !latestInfo.policies))
        const latestStatus = latestInfo.status ?? initialStatus

        setUser({
          accessKey: targetAccessKey,
          memberOf: latestMemberOf,
          policy: directPolicies,
          status: latestStatus,
        })
        setOriginalMemberOf(latestMemberOf)
        setOriginalStatus(latestStatus)
        const names = canListGroups && Array.isArray(groups) ? (groups as string[]) : latestMemberOf
        setGroupsList(names.map((group) => ({ label: group, value: group })))
        setPoliciesList(
          Object.keys((policies as Record<string, unknown> | undefined) ?? {}).map((policy) => ({
            label: policy,
            value: policy,
          })),
        )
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
  }, [
    availableTabs,
    canListGroups,
    canAssignGroups,
    canEditAccount,
    canEditPolicies,
    getUser,
    getUserForEdit,
    listGroup,
    listPolicies,
    loadVersion,
    message,
    open,
    row,
    t,
  ])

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
      if (canChangeSecret && secretKey) {
        await createUser(
          {
            accessKey: user.accessKey,
            secretKey,
            status: user.status,
          },
          { suppress403Redirect: true },
        )
        setSecretKey("")
        setOriginalStatus(user.status)
      } else if (statusChanged) {
        if (editor && !editor.accessOnly) await editor.toggleStatus()
        else await changeUserStatus(user.accessKey, { status: user.status })
        setOriginalStatus(user.status)
      }

      if (policiesChanged) {
        await setUserOrGroupPolicy({
          policyName: user.policy,
          userOrGroup: user.accessKey,
          isGroup: false,
        })
        setOriginalPolicies(user.policy)
      }

      const updates = [
        ...addedGroups.map((group) => ({ group, isRemove: false })),
        ...removedGroups.map((group) => ({ group, isRemove: true })),
      ]
      if (updates.length) {
        const results = await Promise.allSettled(
          updates.map((update) => updateGroupMembers({ ...update, members: [user.accessKey], groupStatus: "enabled" })),
        )
        const completed = new Set(originalMemberOf)
        const failed: string[] = []
        results.forEach((result, index) => {
          const { group, isRemove } = updates[index]
          if (result.status === "rejected") failed.push(group)
          else if (isRemove) completed.delete(group)
          else completed.add(group)
        })
        setOriginalMemberOf([...completed])
        if (failed.length) {
          message.error(t("Group updates failed for {groups}", { groups: failed.join(", ") }))
          onSuccess()
          return
        }
      }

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
        aria-busy={loading || submitting}
      >
        <DialogHeader>
          <DialogTitle>{row?.accessKey || t("Account")}</DialogTitle>
        </DialogHeader>

        <DialogBody className="min-h-0 overflow-y-auto overscroll-contain">
          {loading ? (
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
                    options={groupsList}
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
                    options={policiesList}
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
