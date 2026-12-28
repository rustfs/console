"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiArrowDownSLine, RiCheckLine, RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Spinner } from "@/components/ui/spinner"
import { Field, FieldContent, FieldLabel } from "@/components/ui/field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandList } from "@/components/ui/command"
import { SearchInput } from "@/components/search-input"
import { DataTable } from "@/components/data-table/data-table"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { groupPolicyBinding } from "@/lib/admin-group-policies"
import { useDataTable } from "@/hooks/use-data-table"
import { useIamActions } from "@/hooks/use-iam-actions"
import { IamActionsError } from "@/components/iam-actions-error"
import { useMessage } from "@/lib/feedback/message"
import { cn } from "@/lib/utils"
import { MultiSelectCommandItem } from "@/components/user/multi-select-command-item"
import type { ColumnDef } from "@tanstack/react-table"

interface PolicyItem {
  name: string
}

interface UserGroupPoliciesProps {
  group: { name: string; policy?: string; policies?: string[]; bindingEtag?: string }
  readOnly: boolean
  onSearch: () => void
  onSavingChange: (saving: boolean) => void
}

export function UserGroupPolicies({ group, readOnly, onSearch, onSavingChange }: UserGroupPoliciesProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:AttachUserOrGroupPolicy" }, { action: "admin:ListUserPolicies" }])
  const { has, retry: retryActions } = useIamActions(!readOnly)
  const canManageAction =
    !readOnly &&
    has("ListPolicies") &&
    has("ReplacePolicyBindings") &&
    !!group.bindingEtag &&
    canAction("admin:AttachUserOrGroupPolicy") &&
    canAction("admin:ListUserPolicies")
  const admin = useAdmin()

  const [searchTerm, setSearchTerm] = React.useState("")
  const [editStatus, setEditStatus] = React.useState(false)
  const [policySelectorOpen, setPolicySelectorOpen] = React.useState(false)
  const [policySearch, setPolicySearch] = React.useState("")
  const [selectedPolicies, setSelectedPolicies] = React.useState<string[]>([])
  const [submitting, setSubmitting] = React.useState(false)
  const [writeError, setWriteError] = React.useState("")
  const activeWrite = React.useRef<AbortController | undefined>(undefined)
  const page = useDirectoryPage(admin.listPolicies, { enabled: editStatus && canManageAction, search: policySearch })
  const loading = page.pending
  const loadError = page.error
  const policies = React.useMemo(
    () => (page.server ? page.rows : [...page.rows].sort((a, b) => a.name.localeCompare(b.name))),
    [page.rows, page.server],
  )
  const activeGroupRef = React.useRef(group.name)
  const triggerId = React.useId()
  const policySearchRef = React.useRef<HTMLInputElement>(null)
  const editButtonRef = React.useRef<HTMLButtonElement>(null)
  const editHeadingRef = React.useRef<HTMLHeadingElement>(null)

  const policyStr = group?.policy
  const currentPolicies = React.useMemo(() => {
    if (group.policies) return group.policies
    if (!policyStr) return []
    return policyStr
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  }, [group.policies, policyStr])

  const policiesData = React.useMemo<PolicyItem[]>(() => currentPolicies.map((name) => ({ name })), [currentPolicies])

  const columns: ColumnDef<PolicyItem>[] = React.useMemo(
    () => [
      {
        id: "name",
        header: () => t("Name"),
        cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span>,
      },
    ],
    [t],
  )

  const { table } = useDataTable<PolicyItem>({
    data: policiesData,
    columns,
    getRowId: (row) => row.name,
    disablePagination: true,
  })

  React.useEffect(() => {
    const col = table.getColumn("name")
    if (col) col.setFilterValue(searchTerm || undefined)
  }, [searchTerm, table])

  React.useEffect(() => {
    activeGroupRef.current = group.name
    setSearchTerm("")
    setEditStatus(false)
    setPolicySelectorOpen(false)
    setPolicySearch("")
    setSelectedPolicies([...currentPolicies])
    setWriteError("")
    setSubmitting(false)
    return () => activeWrite.current?.abort()
  }, [admin, currentPolicies, group.name, group.bindingEtag])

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
    setSelectedPolicies([...currentPolicies])
    setPolicySelectorOpen(false)
    setPolicySearch("")
    setEditStatus(true)
  }

  const cancelEditing = () => {
    if (submitting) return
    if (writeError) onSearch()
    setSelectedPolicies([...currentPolicies])
    setPolicySelectorOpen(false)
    setEditStatus(false)
  }

  const changePage = (move?: () => void) => {
    if (!move) return
    return () => {
      // The paging button becomes disabled. Keep Escape scoped to the selector.
      policySearchRef.current?.focus()
      move()
    }
  }

  const togglePolicy = (value: string) => {
    if (loading || loadError || submitting || writeError) return
    setSelectedPolicies((prev) => (prev.includes(value) ? prev.filter((p) => p !== value) : [...prev, value]))
  }

  const changed =
    selectedPolicies.length !== currentPolicies.length ||
    selectedPolicies.some((name) => !currentPolicies.includes(name))
  const canSave =
    canManageAction && !loading && !loadError && !submitting && !writeError && changed && selectedPolicies.length <= 100

  const changePolicies = async () => {
    if (!canSave || activeWrite.current || !group.name) return
    const targetName = group.name
    const controller = new AbortController()
    activeWrite.current = controller
    const { signal } = controller
    let dispatched = false
    setSubmitting(true)
    onSavingChange(true)
    try {
      if (!(await checkAction("admin:AttachUserOrGroupPolicy")) || !(await checkAction("admin:ListUserPolicies"))) {
        if (!signal.aborted) message.error(t("Access Denied"))
        return
      }
      if (signal.aborted) return
      const replace = await admin.preparePolicyReplacement(groupPolicyBinding(group, selectedPolicies), signal)
      if (signal.aborted || activeGroupRef.current !== targetName) return
      if (!replace) throw new Error("Group policy editing is unavailable")
      dispatched = true
      await replace()
      if (signal.aborted || activeGroupRef.current !== targetName) return
      message.success(t("Edit Success"))
      setEditStatus(false)
      setPolicySelectorOpen(false)
      onSearch()
    } catch (error) {
      if (signal.aborted) return
      const status = (error as { status?: number })?.status
      if (status === 409 || status === 412) setWriteError(t("Configuration changed. Refresh and try again."))
      else if (dispatched && (!status || status === 408 || status >= 500)) setWriteError(t("Unconfirmed"))
      else {
        const reason = status === 403 ? t("Access Denied") : t("Edit Failed")
        if (dispatched) setWriteError(reason)
        else message.error(reason)
      }
    } finally {
      if (activeWrite.current === controller) activeWrite.current = undefined
      if (!signal.aborted) {
        setSubmitting(false)
        onSavingChange(false)
      }
    }
  }

  return (
    <div className="space-y-4">
      {retryActions && <IamActionsError onRetry={retryActions} />}
      {!editStatus ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-full sm:max-w-xs">
            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder={t("Search Policy")}
              clearable
              className="w-full"
            />
          </div>
          <Button
            ref={editButtonRef}
            variant="outline"
            className="inline-flex items-center gap-2"
            onClick={startEditing}
            disabled={!canManageAction}
          >
            <RiAddLine className="size-4" aria-hidden />
            {t("Edit Policy")}
          </Button>
        </div>
      ) : (
        <div className="space-y-4 border bg-muted/20 p-3" aria-busy={loading || submitting}>
          <div className="flex items-center justify-between gap-3">
            <h3 ref={editHeadingRef} tabIndex={-1} className="text-sm font-medium outline-none">
              {t("Edit")} {t("Policies")}
            </h3>
            <span className="text-xs tabular-nums text-muted-foreground">{selectedPolicies.length}</span>
          </div>

          <Field className="flex w-full flex-col gap-2">
            <FieldLabel htmlFor={triggerId} className="text-sm font-medium">
              {t("Select user group policies")}
            </FieldLabel>
            <FieldContent className="space-y-2">
              <Popover open={policySelectorOpen} onOpenChange={setPolicySelectorOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      id={triggerId}
                      type="button"
                      variant="outline"
                      className="min-h-10 w-full min-w-0 justify-between gap-2"
                      aria-haspopup="listbox"
                      aria-expanded={policySelectorOpen}
                      aria-label={`${t("Select user group policies")}: ${selectedPolicies.length ? selectedPolicies.join(", ") : t("No Data")}`}
                      disabled={!canManageAction || loading || loadError || submitting || !!writeError}
                    >
                      <span className="truncate">
                        {selectedPolicies.length ? selectedPolicies.join(", ") : t("Select user group policies")}
                      </span>
                      <RiArrowDownSLine className="size-4 text-muted-foreground" aria-hidden />
                    </Button>
                  }
                />
                <PopoverContent className="w-(--anchor-width) max-w-(--available-width) p-0" align="start">
                  <Command shouldFilter={!page.server}>
                    <CommandInput
                      ref={policySearchRef}
                      aria-label={t("Search Policy")}
                      placeholder={t("Search Policy")}
                      value={policySearch}
                      onValueChange={setPolicySearch}
                    />
                    <CommandList role="listbox" aria-label={t("Policies")} aria-multiselectable="true">
                      <CommandEmpty>
                        {loading ? t("Loading…") : loadError ? t("Failed to get data") : t("No Data")}
                      </CommandEmpty>
                      <CommandGroup>
                        {policies.map((option) => (
                          <MultiSelectCommandItem
                            key={option.name}
                            value={option.name}
                            selected={selectedPolicies.includes(option.name)}
                            onSelect={() => togglePolicy(option.name)}
                          >
                            <RiCheckLine
                              className={cn(
                                "me-2 size-4",
                                selectedPolicies.includes(option.name) ? "opacity-100" : "opacity-0",
                              )}
                            />
                            <span className="min-w-0 break-all">{option.name}</span>
                          </MultiSelectCommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                  {page.server && (
                    <CursorPagination
                      page={page.page}
                      previous={changePage(page.previous)}
                      next={changePage(page.next)}
                      pending={loading || submitting}
                    />
                  )}
                </PopoverContent>
              </Popover>
            </FieldContent>
          </Field>

          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Spinner className="size-4" aria-hidden />
              {t("Loading…")}
            </div>
          ) : loadError || writeError ? (
            <div className="flex items-center justify-between gap-3 border border-dashed p-3" role="alert">
              <p className="min-w-0 break-words text-sm text-destructive">{writeError || t("Failed to get data")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={writeError ? onSearch : page.refresh}
              >
                <RiRefreshLine className="size-4" aria-hidden />
                {t("Refresh")}
              </Button>
            </div>
          ) : selectedPolicies.length > 0 ? (
            <div className="flex min-w-0 flex-wrap gap-2">
              {selectedPolicies.slice(0, 5).map((value) => (
                <Badge key={value} variant="secondary" className="h-auto max-w-full whitespace-normal">
                  <span className="break-all">{value}</span>
                </Badge>
              ))}
              {selectedPolicies.length > 5 ? <Badge variant="outline">+{selectedPolicies.length - 5}</Badge> : null}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
            <Button type="button" variant="outline" onClick={cancelEditing} disabled={submitting}>
              {t("Cancel")}
            </Button>
            <Button type="button" onClick={changePolicies} disabled={!canSave}>
              {submitting ? <Spinner className="size-4" /> : null}
              {t("Save")}
            </Button>
          </div>
        </div>
      )}
      {!editStatus ? <DataTable table={table} caption={t("Policies")} /> : null}
    </div>
  )
}
