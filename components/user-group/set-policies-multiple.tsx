"use client"

import { usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Spinner } from "@/components/ui/spinner"
import { SearchInput } from "@/components/search-input"
import { DataTable } from "@/components/data-table/data-table"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { IamBatchStatus } from "@/components/iam-batch-status"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { useIamBatch } from "@/hooks/use-iam-batch"
import type { DirectoryGroup, DirectoryPolicy } from "@/lib/admin-directory"
import { prepareGroupPolicies, type GroupPolicyMode } from "@/lib/admin-group-policies"
import { useDataTable } from "@/hooks/use-data-table"
import { usePolicies } from "@/hooks/use-policies"
import { useMessage } from "@/lib/feedback/message"
import type { ColumnDef } from "@tanstack/react-table"

interface UserGroupSetPoliciesMultipleProps {
  groups: DirectoryGroup[]
  onClose: () => void
  onChangePoliciesSuccess: () => void
}

export function UserGroupSetPoliciesMultiple({
  groups,
  onClose,
  onChangePoliciesSuccess,
}: UserGroupSetPoliciesMultipleProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const admin = useAdmin()
  const batch = useIamBatch(admin)
  const { canAction, checkAction } = usePermissions()
  const canManageAction = canAction("admin:AttachUserOrGroupPolicy") && canAction("admin:ListUserPolicies")
  const { setUserOrGroupPolicy } = usePolicies()
  const [searchTerm, setSearchTerm] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [unconfirmed, setUnconfirmed] = React.useState(false)
  const [conflict, setConflict] = React.useState(false)
  const [failed, setFailed] = React.useState<DirectoryGroup[]>()
  const mode = React.useRef<GroupPolicyMode | undefined>(undefined)
  const active = React.useRef<AbortController | undefined>(undefined)
  React.useEffect(() => () => active.current?.abort(), [])

  const targets = failed ?? groups
  const page = useDirectoryPage(admin.listPolicies, {
    enabled: canManageAction,
    search: searchTerm,
  })
  const loading = page.pending
  const loadError = page.error
  const [checked, setChecked] = React.useState<string[]>([])
  const busy = submitting || batch.busy
  const locked = busy || batch.pending || unconfirmed || conflict
  const selectionLocked = locked || !!failed
  const disabled =
    !canManageAction || !checked.length || checked.length > 100 || !targets.length || loading || loadError || locked

  const filteredPolicies = React.useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase()
    if (page.server || !keyword) return page.rows
    return page.rows.filter((p) => p.name.toLowerCase().includes(keyword))
  }, [page.rows, page.server, searchTerm])
  const allVisibleSelected = filteredPolicies.length > 0 && filteredPolicies.every((p) => checked.includes(p.name))
  const someVisibleSelected = filteredPolicies.some((p) => checked.includes(p.name))

  const isSelected = React.useCallback((name: string) => checked.includes(name), [checked])

  const toggleSelection = React.useCallback((name: string, value: boolean) => {
    setChecked((prev) => (value ? (prev.includes(name) ? prev : [...prev, name]) : prev.filter((p) => p !== name)))
  }, [])

  const toggleSelectAll = React.useCallback(
    (value: boolean) => {
      const visibleNames = filteredPolicies.map((p) => p.name)
      if (!visibleNames.length) return
      setChecked((prev) =>
        value ? Array.from(new Set([...prev, ...visibleNames])) : prev.filter((n) => !visibleNames.includes(n)),
      )
    },
    [filteredPolicies],
  )

  const columns: ColumnDef<DirectoryPolicy>[] = React.useMemo(
    () => [
      {
        id: "select",
        header: () => (
          <Checkbox
            aria-label={`${t("Select")} ${t("Policies")}`}
            checked={allVisibleSelected}
            indeterminate={!allVisibleSelected && someVisibleSelected}
            onCheckedChange={(v) => toggleSelectAll(v === true)}
            disabled={loading || selectionLocked}
          />
        ),
        enableSorting: false,
        cell: ({ row }) => (
          <Checkbox
            aria-label={`${t("Select")} ${row.original.name}`}
            checked={isSelected(row.original.name)}
            onCheckedChange={(v) => toggleSelection(row.original.name, v === true)}
            disabled={loading || selectionLocked}
          />
        ),
        meta: { maxWidth: "3rem" },
      },
      {
        id: "name",
        header: () => t("Name"),
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
      },
    ],
    [
      t,
      allVisibleSelected,
      someVisibleSelected,
      isSelected,
      loading,
      selectionLocked,
      toggleSelectAll,
      toggleSelection,
    ],
  )

  const { table } = useDataTable<DirectoryPolicy>({
    data: filteredPolicies,
    columns,
    getRowId: (row) => row.name,
    disablePagination: true,
    manualSorting: page.server,
  })

  const changePolicies = async () => {
    if (disabled || active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setSubmitting(true)
    try {
      if (!(await checkAction("admin:AttachUserOrGroupPolicy")) || !(await checkAction("admin:ListUserPolicies"))) {
        if (!signal.aborted) message.error(t("Access Denied"))
        return
      }
      const change = await prepareGroupPolicies(admin, targets, checked, setUserOrGroupPolicy, signal, mode.current)
      if (signal.aborted) return
      mode.current = change.mode
      const complete = (failedIndices: number[]) => {
        if (signal.aborted) return
        if (failedIndices.length) {
          setFailed(failedIndices.map((index) => targets[index]))
          return
        }
        message.success(t("Edit Success"))
        onClose()
        onChangePoliciesSuccess()
      }
      if (change.mode === "batch") {
        await batch.run(change.submit, complete)
      } else {
        const result = await change.submit()
        if (signal.aborted) return
        if (result.unconfirmed) setUnconfirmed(true)
        else if (change.mode === "single" && result.conflict) setConflict(true)
        complete(result.failed)
      }
    } catch (error) {
      if (!signal.aborted) {
        const status = (error as { status?: number })?.status
        if (status === 409 || status === 412) {
          setFailed(targets)
          setConflict(true)
          return
        }
        const denied = status === 403 || targets.some((group) => !group.bindingEtag)
        message.error(denied ? t("Access Denied") : t("Edit Failed"))
      }
    } finally {
      active.current = undefined
      if (!signal.aborted) setSubmitting(false)
    }
  }

  const cannotClose = busy || (batch.pending && !batch.failed && !batch.unconfirmed && !batch.conflict)
  const closeModal = () => {
    if (cannotClose || active.current) return
    onClose()
    if (failed || batch.pending) onChangePoliciesSuccess()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeModal()
      }}
      disablePointerDismissal
    >
      <DialogContent
        className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl"
        aria-busy={loading || busy}
        showCloseButton={!cannotClose}
      >
        <DialogHeader>
          <DialogTitle>{t("Batch allocation policies")}</DialogTitle>
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void changePolicies()
          }}
        >
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto overscroll-contain">
            <p
              role={failed ? "alert" : undefined}
              className={failed ? "break-words text-sm text-destructive" : "break-words text-sm text-muted-foreground"}
            >
              {failed && !unconfirmed ? t("Edit Failed") : t("User Groups")} ·{" "}
              {targets.map((group) => group.name).join(", ")}
            </p>
            <IamBatchStatus batch={batch} onReconcile={closeModal} />
            {conflict && (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-sm text-destructive">
                  {t("Configuration changed. Refresh and try again.")}
                </p>
                <Button type="button" variant="outline" size="sm" onClick={closeModal}>
                  {t("Refresh")}
                </Button>
              </div>
            )}
            {unconfirmed && (
              <p role="alert" className="text-sm text-destructive">
                {t("Unconfirmed")} · {t("Refresh Status")}
              </p>
            )}
            {!canManageAction ? (
              <p role="alert" className="text-sm text-destructive">
                {t("Access Denied")}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SearchInput
                    value={searchTerm}
                    onChange={setSearchTerm}
                    placeholder={t("Search Policy")}
                    clearable
                    className="w-full sm:max-w-xs"
                    disabled={locked}
                  />
                  <span
                    className={checked.length > 100 ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
                    aria-live="polite"
                  >
                    {t("Policies")} · {checked.length}/100
                  </span>
                </div>

                {loadError ? (
                  <div
                    className="flex min-h-48 flex-col items-center justify-center gap-3 border border-dashed p-6 text-center"
                    role="alert"
                  >
                    <p className="max-w-md text-sm text-destructive">{t("Failed to get data")}</p>
                    <Button type="button" variant="outline" disabled={locked} onClick={page.refresh}>
                      <RiRefreshLine className="size-4" aria-hidden />
                      {t("Refresh")}
                    </Button>
                  </div>
                ) : (
                  <>
                    <DataTable table={table} isLoading={loading} />
                    {page.server && <CursorPagination {...page} pending={loading || locked} />}
                  </>
                )}
              </>
            )}
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal} disabled={cannotClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={disabled}>
              {busy ? <Spinner className="size-4" /> : null}
              {failed ? t("Retry") : t("Submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
