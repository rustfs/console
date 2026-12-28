"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { useMessage } from "@/lib/feedback/message"
import { useGroups } from "@/hooks/use-groups"
import type { GroupEditor } from "@/lib/admin-client"
import { UserGroupMembers } from "./members"
import { UserGroupPolicies } from "./policies"

interface GroupInfo {
  name: string
  members: string[]
  status: string
  policy?: string
  policies?: string[]
  bindingEtag?: string
}

interface UserGroupEditFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  row: { name: string; readOnly: boolean } | null
  onSuccess: () => void
}

export function UserGroupEditForm({ open, onOpenChange, row, onSuccess }: UserGroupEditFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:EnableGroup" }, { action: "admin:DisableGroup" }])
  const { viewGroup, getGroupForEdit, updateGroupStatus } = useGroups()
  const readOnly = !!row?.readOnly
  const [editor, setEditor] = React.useState<GroupEditor>()
  const [editingMembers, setEditingMembers] = React.useState(false)
  const [savingPolicies, setSavingPolicies] = React.useState(false)
  const [editError, setEditError] = React.useState("")
  const conditionalGroup = React.useRef("")

  const [group, setGroup] = React.useState<GroupInfo>({
    name: "",
    members: [],
    status: "enabled",
  })
  const canChangeStatus =
    !readOnly &&
    !savingPolicies &&
    (!editor || (editor.canToggle && !editingMembers && !editError)) &&
    canAction(group.status === "enabled" ? "admin:DisableGroup" : "admin:EnableGroup")
  const [activeTab, setActiveTab] = React.useState("users")
  const [statusBoolean, setStatusBoolean] = React.useState(true)
  const [loadedName, setLoadedName] = React.useState("")
  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState("")
  const [loadVersion, setLoadVersion] = React.useState(0)
  const [statusUpdating, setStatusUpdating] = React.useState(false)
  const activeNameRef = React.useRef("")
  const isCurrentGroup = loadedName === group.name && group.name === row?.name

  React.useEffect(() => {
    const targetName = open ? (row?.name ?? "") : ""
    activeNameRef.current = targetName
    if (conditionalGroup.current !== targetName) conditionalGroup.current = ""
    if (!targetName) return

    let cancelled = false
    setEditor(undefined)
    setEditError("")
    setEditingMembers(false)
    setSavingPolicies(false)
    setGroup({ name: targetName, members: [], status: "enabled" })
    setLoadedName("")
    setStatusBoolean(false)
    setActiveTab("users")
    setLoadError("")
    setLoading(true)

    const load = async () => {
      if (!readOnly) {
        const pinned = conditionalGroup.current === targetName
        try {
          const snapshot = await getGroupForEdit(targetName, pinned)
          if (snapshot) return snapshot
        } catch (error) {
          // A failed conditional read must not turn Refresh into an unconditional edit.
          if (!cancelled) conditionalGroup.current = targetName
          throw error
        }
      }
      if (cancelled) return
      return { group: await viewGroup(targetName), editor: undefined }
    }
    load()
      .then((snapshot) => {
        if (!snapshot || cancelled || activeNameRef.current !== targetName) return
        if (snapshot.editor) conditionalGroup.current = targetName
        setEditor(snapshot.editor)
        const nextGroup = snapshot.group as GroupInfo
        setGroup(nextGroup)
        setStatusBoolean(nextGroup.status === "enabled")
        setLoadedName(targetName)
      })
      .catch((error) => {
        if (cancelled || activeNameRef.current !== targetName) return
        setLoadError((error as Error)?.message || t("Failed to get data"))
      })
      .finally(() => {
        if (!cancelled && activeNameRef.current === targetName) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [getGroupForEdit, viewGroup, loadVersion, open, readOnly, row?.name, t])

  const reportEditError = (error: unknown) => {
    const rejected = error as { status?: number; reason?: string }
    if (rejected?.status === 409 && rejected.reason === "ETAG_MISMATCH") {
      setEditError(t("Configuration changed. Refresh and try again."))
    } else if (rejected?.status === 403) {
      setEditError(t("Access Denied"))
    } else if (rejected?.reason === "GROUP_CHANGE_UNCONFIRMED") {
      setEditError(t("The membership change may have taken effect. Refresh to verify."))
    } else {
      setEditError((error as Error)?.message || t("Edit Failed"))
    }
  }

  const handleStatusToggle = async (checked: boolean) => {
    if (!canChangeStatus || !isCurrentGroup || loading || loadError || statusUpdating) return
    const nextStatus = checked ? "enabled" : "disabled"
    if (nextStatus === group.status) return
    const targetName = group.name
    const previousStatus = group.status
    setStatusBoolean(checked)
    setStatusUpdating(true)

    try {
      if (!(await checkAction(checked ? "admin:EnableGroup" : "admin:DisableGroup")))
        throw new Error(t("Access Denied"))
      if (editor) await editor.toggleStatus()
      else await updateGroupStatus(targetName, { ...group, status: nextStatus })
      if (activeNameRef.current !== targetName) return
      if (editor) refreshGroup()
      else setGroup((current) => ({ ...current, status: nextStatus }))
      onSuccess()
    } catch (error) {
      if (activeNameRef.current === targetName) {
        if (editor) reportEditError(error)
        else message.error((error as Error)?.message || t("Edit Failed"))
        setStatusBoolean(previousStatus === "enabled")
      }
    } finally {
      if (activeNameRef.current === targetName) setStatusUpdating(false)
    }
  }

  const closeModal = () => onOpenChange(false)
  const handleOpenChange = (nextOpen: boolean) => {
    if ((!statusUpdating && !savingPolicies) || nextOpen) onOpenChange(nextOpen)
  }
  const refreshGroup = () => setLoadVersion((current) => current + 1)
  const refreshAfterChange = () => {
    refreshGroup()
    onSuccess()
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent
        className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl"
        aria-busy={loading || statusUpdating || savingPolicies}
      >
        <DialogHeader>
          <DialogTitle>{row?.name || t("Members")}</DialogTitle>
        </DialogHeader>

        <DialogBody className="min-h-0 overflow-y-auto overscroll-contain">
          {loading ? (
            <div
              className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner className="size-4" />
              {t("Loading…")}
            </div>
          ) : loadError ? (
            <div
              className="flex min-h-64 flex-col items-center justify-center gap-3 border border-dashed p-6 text-center"
              role="alert"
            >
              <p className="max-w-md text-sm text-destructive">{loadError}</p>
              <Button type="button" variant="outline" onClick={refreshGroup}>
                <RiRefreshLine className="size-4" aria-hidden />
                {t("Refresh")}
              </Button>
            </div>
          ) : isCurrentGroup ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between border px-3 py-2">
                <label htmlFor="user-group-status" className="text-sm text-muted-foreground">
                  {t("Status")}
                </label>
                <Switch
                  id="user-group-status"
                  checked={statusBoolean}
                  onCheckedChange={handleStatusToggle}
                  disabled={!canChangeStatus || loading || Boolean(loadError) || statusUpdating || !isCurrentGroup}
                />
              </div>

              {editError ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
                  <p className="break-words text-sm text-destructive">{editError}</p>
                  <Button type="button" variant="outline" size="sm" onClick={refreshGroup}>
                    <RiRefreshLine className="size-4" aria-hidden />
                    {t("Refresh")}
                  </Button>
                </div>
              ) : null}
              <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-col gap-4">
                <TabsList className="justify-start overflow-x-auto overflow-y-hidden">
                  <TabsTrigger value="users" disabled={savingPolicies}>
                    {t("Members")}
                  </TabsTrigger>
                  <TabsTrigger value="policy" disabled={!!editor && editingMembers}>
                    {t("Policies")}
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="users" className="mt-0">
                  <UserGroupMembers
                    group={group}
                    readOnly={readOnly || (!!editor && (statusUpdating || !!editError))}
                    onSearch={refreshAfterChange}
                    editor={editor}
                    onEditingChange={setEditingMembers}
                    onEditError={reportEditError}
                  />
                </TabsContent>
                <TabsContent value="policy" className="mt-0">
                  <UserGroupPolicies
                    group={group}
                    readOnly={readOnly || statusUpdating || !!editError}
                    onSearch={refreshAfterChange}
                    onSavingChange={setSavingPolicies}
                  />
                </TabsContent>
              </Tabs>
            </div>
          ) : null}
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeModal} disabled={statusUpdating || savingPolicies}>
            {t("Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
