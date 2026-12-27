"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Spinner } from "@/components/ui/spinner"
import { SearchInput } from "@/components/search-input"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { UserSelector } from "@/components/user/selector"
import { useGroups } from "@/hooks/use-groups"
import type { GroupEditor } from "@/lib/admin-client"
import { useMessage } from "@/lib/feedback/message"
import type { ColumnDef } from "@tanstack/react-table"

interface MemberItem {
  name: string
}

type MemberOperation = Awaited<ReturnType<NonNullable<GroupEditor["batchModifyMembers"]>>>

interface UserGroupMembersProps {
  group: { name: string; members?: string[] }
  readOnly: boolean
  onSearch: () => void
  editor?: GroupEditor
  onEditingChange: (editing: boolean) => void
  onEditError: (error: unknown) => void
}

export function UserGroupMembers({
  group,
  readOnly,
  onSearch,
  editor,
  onEditingChange,
  onEditError,
}: UserGroupMembersProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([
    { action: "admin:AddUserToGroup" },
    { action: "admin:RemoveUserFromGroup" },
    { action: "admin:ListUsers" },
  ])
  const mayAdd = !readOnly && canAction("admin:AddUserToGroup") && canAction("admin:ListUsers")
  const mayRemove = !readOnly && canAction("admin:RemoveUserFromGroup")
  const canMix = !!editor?.batchModifyMembers && mayAdd && mayRemove
  const canAdd = mayAdd && (!editor || editor.canAdd || canMix)
  const canRemove = mayRemove && (!editor || editor.canRemove || canMix)
  const canManageAction = canAdd || canRemove
  const { updateGroupMembers } = useGroups()

  const [editStatus, setEditStatus] = React.useState(false)
  const [searchTerm, setSearchTerm] = React.useState("")
  const [members, setMembers] = React.useState<string[]>([])
  const [submitting, setSubmitting] = React.useState(false)
  const busy = React.useRef(false)
  const [operation, setOperation] = React.useState<MemberOperation>()
  const [checkFailed, setCheckFailed] = React.useState(false)
  const { addedMembers, removedMembers } = React.useMemo(() => {
    const before = new Set(group.members)
    const after = new Set(members)
    const addedMembers = members.filter((item) => !before.has(item))
    const removedMembers = (group.members ?? []).filter((item) => !after.has(item))
    return { addedMembers, removedMembers }
  }, [group.members, members])
  const mixed = !!editor && addedMembers.length > 0 && removedMembers.length > 0
  let warning = ""
  if (mixed && !canMix) warning = t("Adding and removing members in one change is unavailable.")
  else if (mixed && addedMembers.length + removedMembers.length > 100)
    warning = t("Change at most 100 members at once.")
  else if (
    editor &&
    !mixed &&
    ((addedMembers.length && !editor.canAdd) || (removedMembers.length && !editor.canRemove))
  )
    warning = t("Add and remove members together.")
  const activeGroupRef = React.useRef(group.name)
  const editButtonRef = React.useRef<HTMLButtonElement>(null)
  const editHeadingRef = React.useRef<HTMLHeadingElement>(null)

  const membersData = React.useMemo<MemberItem[]>(
    () => (group.members ?? []).map((name) => ({ name })),
    [group.members],
  )

  const columns: ColumnDef<MemberItem>[] = React.useMemo(
    () => [
      {
        id: "name",
        header: () => t("Name"),
        cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span>,
      },
    ],
    [t],
  )

  const { table } = useDataTable<MemberItem>({
    data: membersData,
    columns,
    getRowId: (row) => row.name,
  })

  React.useEffect(() => {
    const col = table.getColumn("name")
    if (col) col.setFilterValue(searchTerm || undefined)
  }, [searchTerm, table])

  React.useEffect(() => {
    activeGroupRef.current = group.name
    setSearchTerm("")
    setEditStatus(false)
    setSubmitting(false)
    busy.current = false
    setOperation(undefined)
    setCheckFailed(false)
    setMembers([...(group.members ?? [])])
    return () => {
      activeGroupRef.current = ""
    }
  }, [group.members, group.name])

  const previousEditStatusRef = React.useRef<boolean | null>(null)

  React.useEffect(() => {
    const previousEditStatus = previousEditStatusRef.current
    previousEditStatusRef.current = editStatus
    if (previousEditStatus === null || previousEditStatus === editStatus) return
    if (editStatus) {
      editHeadingRef.current?.focus()
    } else {
      editButtonRef.current?.focus()
    }
  }, [editStatus])

  const startEditing = () => {
    if (!canManageAction) return
    setMembers([...(group?.members ?? [])])
    setEditStatus(true)
    onEditingChange(true)
  }

  const cancelEditing = () => {
    setMembers([...(group?.members ?? [])])
    setEditStatus(false)
    onEditingChange(false)
  }

  const changeMembers = async () => {
    if (busy.current || (!operation && (!canManageAction || warning))) return
    const targetName = group.name
    if (!addedMembers.length && !removedMembers.length) {
      cancelEditing()
      return
    }

    busy.current = true
    setSubmitting(true)
    try {
      if (!operation && addedMembers.length && (!canAdd || !(await checkAction("admin:AddUserToGroup"))))
        throw new Error(t("Access Denied"))
      if (!operation && removedMembers.length && (!canRemove || !(await checkAction("admin:RemoveUserFromGroup"))))
        throw new Error(t("Access Denied"))
      if (activeGroupRef.current !== targetName) return
      let pending = operation
      if (!pending && mixed && editor?.batchModifyMembers)
        pending = await editor.batchModifyMembers(addedMembers, removedMembers)
      if (pending) {
        if (activeGroupRef.current !== targetName) return
        setOperation(pending)
        setCheckFailed(false)
        // Retain the receipt and draft on an inconclusive read. Refresh only checks this operation.
        for (let attempt = 0; ; attempt++) {
          if (activeGroupRef.current !== targetName) return
          const status = await pending.check().catch(() => undefined)
          if (activeGroupRef.current !== targetName) return
          if (!status) {
            setCheckFailed(true)
            return
          }
          if (status.done) {
            setOperation(undefined)
            if (status.error) throw status.error
            break
          }
          if (attempt === 5) return
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
      } else if (editor) {
        await editor.changeMembers(addedMembers, removedMembers)
      } else if (addedMembers.length) {
        await updateGroupMembers({
          group: targetName,
          members: addedMembers,
          isRemove: false,
          groupStatus: "enabled",
        })
      }

      if (!editor && removedMembers.length) {
        await updateGroupMembers({
          group: targetName,
          members: removedMembers,
          isRemove: true,
          groupStatus: "enabled",
        })
      }

      if (activeGroupRef.current !== targetName) return
      message.success(t("Edit Success"))
      setEditStatus(false)
      onSearch()
    } catch (error) {
      if (activeGroupRef.current === targetName) {
        if (editor) {
          onEditError(error)
          return
        }
        message.error((error as Error).message || t("Edit Failed"))
        setEditStatus(false)
        onSearch()
      }
    } finally {
      if (activeGroupRef.current === targetName) {
        busy.current = false
        setSubmitting(false)
      }
    }
  }

  return (
    <div className="space-y-4">
      {!editStatus ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-full sm:max-w-xs">
            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder={t("Search User")}
              clearable
              className="w-full"
            />
          </div>
          <Button
            ref={editButtonRef}
            type="button"
            variant="outline"
            className="inline-flex items-center gap-2"
            onClick={startEditing}
            disabled={!canManageAction}
          >
            <RiAddLine className="size-4" aria-hidden />
            {t("Edit User")}
          </Button>
        </div>
      ) : (
        <div className="space-y-4 border bg-muted/20 p-3" aria-busy={submitting}>
          <div className="flex items-center justify-between gap-3">
            <h3 ref={editHeadingRef} tabIndex={-1} className="text-sm font-medium outline-none">
              {t("Edit")} {t("Members")}
            </h3>
            <span className="text-xs tabular-nums text-muted-foreground">{members.length}</span>
          </div>

          <UserSelector
            value={members}
            onChange={setMembers}
            knownUsers={canAdd ? undefined : (group.members ?? [])}
            isDisabled={(name) => (group.members?.includes(name) ? !canRemove : !canAdd)}
            label={t("Select user group members")}
            placeholder={t("Select user group members")}
            disabled={!canManageAction || submitting || !!operation}
          />

          {members.length > 0 ? (
            <div className="flex min-w-0 flex-wrap gap-2">
              {members.slice(0, 5).map((member) => (
                <Badge key={member} variant="secondary" className="h-auto max-w-full whitespace-normal">
                  <span className="break-all">{member}</span>
                </Badge>
              ))}
              {members.length > 5 ? <Badge variant="outline">+{members.length - 5}</Badge> : null}
            </div>
          ) : null}

          {operation ? (
            <p
              role={checkFailed ? "alert" : "status"}
              className={checkFailed ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
            >
              {checkFailed ? t("Failed to refresh status") : t("in progress")}{" "}
              <span className="break-all font-mono text-xs">{operation.name}</span>
            </p>
          ) : warning && !readOnly ? (
            <p role="alert" className="text-sm text-destructive">
              {warning}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
            <Button type="button" variant="outline" onClick={cancelEditing} disabled={submitting || !!operation}>
              {t("Cancel")}
            </Button>
            <Button
              type="button"
              onClick={changeMembers}
              disabled={submitting || (!operation && (!canManageAction || !!warning))}
            >
              {submitting ? <Spinner className="size-4" /> : null}
              {operation ? t("Refresh Status") : t("Save")}
            </Button>
          </div>
        </div>
      )}
      {!editStatus ? <DataTable table={table} caption={t("Members")} /> : null}
    </div>
  )
}
