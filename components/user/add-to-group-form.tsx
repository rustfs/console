"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { IamBatchStatus } from "@/components/iam-batch-status"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { useIamBatch } from "@/hooks/use-iam-batch"
import { usePermissions } from "@/hooks/use-permissions"
import { useGroups } from "@/hooks/use-groups"
import type { DirectoryGroup } from "@/lib/admin-directory"
import { useMessage } from "@/lib/feedback/message"
import { buildAddUsersToGroupsRequests } from "@/lib/user-group-memberships"
import { UserEditGroups } from "./edit/groups"

interface UserAddToGroupFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  selectedUsers: string[]
  onSuccess: () => void
}

export function UserAddToGroupForm({ open, onOpenChange, selectedUsers, onSuccess }: UserAddToGroupFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { checkAction } = usePermissions()
  const { listGroup, updateGroupMembers } = useGroups()
  const admin = useAdmin()
  const session = React.useMemo(() => ({ admin, open }), [admin, open])
  const batch = useIamBatch(session)
  const active = React.useRef<AbortController | null>(null)
  const [groups, setGroups] = React.useState<DirectoryGroup[]>([])
  const [groupsList, setGroupsList] = React.useState<DirectoryGroup[]>([])
  const [mode, setMode] = React.useState<"batch" | "legacy">()
  const [search, setSearch] = React.useState("")
  const [loadError, setLoadError] = React.useState("")
  const [loadVersion, setLoadVersion] = React.useState(0)
  const [submitError, setSubmitError] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [retry, setRetry] = React.useState(false)
  const [unconfirmed, setUnconfirmed] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    let cancelled = false
    setGroups([])
    setGroupsList([])
    setMode(undefined)
    setSearch("")
    setLoadError("")
    setSubmitError("")
    setSubmitting(false)
    setRetry(false)
    setUnconfirmed(false)
    async function load() {
      if (await admin.hasIamBatch("BatchModifyGroupMembers")) {
        if (!cancelled) setMode("batch")
        return
      }
      if (cancelled) return
      const names = (await listGroup()) as string[] | undefined
      if (cancelled) return
      setGroupsList(
        (names ?? [])
          .slice()
          .sort((a, b) => a.localeCompare(b))
          .map((name) => ({ name })),
      )
      setMode("legacy")
    }
    void load().catch(() => {
      if (!cancelled) setLoadError("Failed to get data")
    })
    return () => {
      cancelled = true
      active.current?.abort()
      active.current = null
    }
  }, [admin, listGroup, loadVersion, open])

  const native = mode === "batch"
  const page = useDirectoryPage(admin.listGroups, { enabled: open && native, search })
  const choices = native ? page.rows : groupsList
  const loading = !mode && !loadError
  const pageError = native && !page.pending && (!page.server || page.error)
  const busy = submitting || batch.busy
  const locked = busy || batch.pending || unconfirmed
  const disabled =
    locked ||
    loading ||
    Boolean(loadError) ||
    pageError ||
    page.pending ||
    !selectedUsers.length ||
    !groups.length ||
    (native && selectedUsers.length > 100)

  function select(names: string[]) {
    // Preserve the revision seen at selection time across searches, pages and partial results.
    const rows = new Map([...choices, ...groups].map((group) => [group.name, group]))
    setGroups(names.flatMap((name) => rows.get(name) ?? []))
  }

  const reconcile = () => {
    setGroups([])
    onSuccess()
    onOpenChange(false)
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (busy) return
    if (!nextOpen && (batch.pending || unconfirmed)) return reconcile()
    onOpenChange(nextOpen)
  }

  const submitForm = async () => {
    if (disabled || active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setSubmitting(true)
    setSubmitError("")
    const complete = (failedIndices: number[], conflictIndices: number[] = []) => {
      if (signal.aborted) return
      if (failedIndices.length < groups.length) onSuccess()
      if (failedIndices.length) {
        const failedGroups = failedIndices.map((index) => groups[index])
        setGroups(failedGroups)
        setRetry(!conflictIndices.length)
        const error = t("Edit Failed") + " (" + failedGroups.length + "/" + groups.length + ")"
        setSubmitError(error)
        message.error(error)
        return
      }
      message.success(t("Edit Success"))
      onOpenChange(false)
    }
    try {
      if (!(await checkAction("admin:AddUserToGroup"))) throw new Error(t("Access Denied"))
      if (signal.aborted) return
      if (native) {
        const add = selectedUsers.map((user) => "users/" + user)
        const requests = groups.map((group) => ({ name: "groups/" + group.name, etag: group.etag ?? "", add }))
        const submit = await admin.prepareIamBatch("BatchModifyGroupMembers", requests, signal)
        if (signal.aborted) return
        if (!submit) throw new Error(t("Configuration changed. Refresh and try again."))
        await batch.run(submit, complete)
        return
      }

      const requests = buildAddUsersToGroupsRequests(
        selectedUsers,
        groups.map((group) => group.name),
      )
      if (requests.length !== groups.length) throw new Error(t("Please select at least one item"))
      const results = await Promise.allSettled(requests.map((request) => updateGroupMembers(request)))
      if (signal.aborted) return
      const failures = results.flatMap((result, index) => {
        if (result.status === "fulfilled") return []
        const status = result.reason?.status
        if (!(typeof status === "number" && status >= 400 && status < 500 && status !== 408)) setUnconfirmed(true)
        return [index]
      })
      complete(failures)
    } catch (error) {
      if (signal.aborted) return
      const errorMessage = (error as Error)?.message || t("Edit Failed")
      setSubmitError(errorMessage)
      message.error(errorMessage)
    } finally {
      if (!signal.aborted) {
        active.current = null
        setSubmitting(false)
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent
        className="max-h-[min(90dvh,44rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg"
        aria-busy={loading || busy}
      >
        <DialogHeader>
          <DialogTitle>{t("Add to Group")}</DialogTitle>
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void submitForm()
          }}
        >
          <DialogBody className="min-h-0 space-y-5 overflow-y-auto overscroll-contain">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="text-sm font-medium">{t("Users")}</div>
                <span className="text-xs tabular-nums text-muted-foreground">{selectedUsers.length}</span>
              </div>
              <div className="flex min-w-0 flex-wrap gap-2">
                {selectedUsers.slice(0, 5).map((user) => (
                  <Badge key={user} variant="secondary" className="h-auto max-w-full justify-start whitespace-normal">
                    <span className="min-w-0 break-all" title={user}>
                      {user}
                    </span>
                  </Badge>
                ))}
                {selectedUsers.length > 5 ? <Badge variant="outline">+{selectedUsers.length - 5}</Badge> : null}
              </div>
            </div>

            <UserEditGroups
              value={groups.map((group) => group.name)}
              options={choices.map(({ name }) => ({ label: name, value: name }))}
              disabled={loading || Boolean(loadError) || locked || retry}
              isDisabled={(name) =>
                native &&
                !groups.some((group) => group.name === name) &&
                (groups.length >= 100 || !choices.find((group) => group.name === name)?.etag)
              }
              onChange={select}
              page={native ? { ...page, search, onSearch: setSearch, error: pageError } : undefined}
            />
            <IamBatchStatus batch={batch} onReconcile={reconcile} />
            {native && choices.some((group) => !group.etag) && (
              <p role="alert" className="text-sm text-destructive">
                {t("Access Denied")}
              </p>
            )}

            {loading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <Spinner className="size-4" aria-hidden />
                {t("Loading…")}
              </div>
            ) : loadError ? (
              <div className="flex items-center justify-between gap-3 border border-dashed p-3" role="alert">
                <p className="min-w-0 break-words text-sm text-destructive">{t(loadError)}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => setLoadVersion((current) => current + 1)}
                >
                  <RiRefreshLine className="size-4" aria-hidden />
                  {t("Refresh")}
                </Button>
              </div>
            ) : null}

            {submitError ? (
              <p className="text-sm text-destructive" role="alert">
                {unconfirmed ? t("Unconfirmed") : submitError}
              </p>
            ) : null}
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => handleOpenChange(false)}
              disabled={busy}
            >
              {t("Cancel")}
            </Button>
            <Button type="submit" className="w-full sm:w-auto" disabled={disabled}>
              {busy ? <Spinner className="size-4" /> : null}
              <span>{t("Save")}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
