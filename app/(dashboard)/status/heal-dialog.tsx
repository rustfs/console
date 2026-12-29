"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useAdmin } from "@/contexts/api-context"
import { usePermissions } from "@/hooks/use-permissions"
import type { AdminClient } from "@/lib/admin-client"
import { healJobId } from "@/lib/admin-heal"

export function HealDialog() {
  const { t } = useTranslation()
  const api = useAdmin()
  const [openedFor, setOpenedFor] = useState<AdminClient>()
  const open = openedFor === api
  return (
    <Dialog open={open} onOpenChange={(next) => setOpenedFor(next ? api : undefined)}>
      <DialogTrigger render={<Button variant="outline" className="min-h-11 sm:min-h-0" />}>
        {t("Healing")}
      </DialogTrigger>
      {open && <HealLookup api={api} close={() => setOpenedFor(undefined)} />}
    </Dialog>
  )
}

function HealLookup({ api, close }: { api: AdminClient; close: () => void }) {
  const { t } = useTranslation()
  const { checkAction, hasUnavailableChecks } = usePermissions()
  const [target, setTarget] = useState("")
  const [result, setResult] = useState<Awaited<ReturnType<AdminClient["getHealJob"]>>>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  function change(value: string) {
    setTarget(value)
    setResult(undefined)
    setError("")
  }

  async function lookup(pageToken?: string) {
    if (request.current || !healJobId(target)) return
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setBusy(true)
    setError("")
    try {
      if (!(await checkAction("admin:Heal"))) {
        if (!signal.aborted) {
          setResult(undefined)
          setError(
            hasUnavailableChecks("/status")
              ? t("Unable to check permissions. Refresh and try again.")
              : t("Permission required"),
          )
        }
        return
      }
      const next = await api.getHealJob(target, signal, pageToken)
      if (!signal.aborted) setResult(next)
    } catch (cause) {
      if (signal.aborted) return
      setResult(undefined)
      const status = cause && typeof cause === "object" && "status" in cause ? cause.status : undefined
      setError(
        status === 404
          ? t("Heal task not found or expired.")
          : status === 403
            ? t("Access Denied")
            : t("Failed to fetch data"),
      )
    } finally {
      request.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  const state = {
    ACCEPTED: t("Queued"),
    RUNNING: t("Running"),
    SUCCEEDED: t("Completed Status"),
    FAILED: t("Failed Status"),
    PARTIAL: t("Partially completed"),
    CANCELLED: t("Canceled"),
  }
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t("Healing")}</DialogTitle>
        <DialogDescription>Admin V5 · {t("Read only")}</DialogDescription>
      </DialogHeader>
      <DialogBody aria-busy={busy} className="space-y-4">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="heal-job">{t("Job ID")}</FieldLabel>
            <Input
              id="heal-job"
              name="job"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              value={target}
              onChange={(event) => change(event.target.value)}
            />
          </Field>
        </FieldGroup>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {result && (
          <div role="status" className="space-y-1 text-sm">
            <p className="font-medium">{state[result.state]}</p>
            {result.completed !== undefined && (
              <p>
                {t("Objects scanned")} · {result.completed}
              </p>
            )}
            <p className="text-muted-foreground">
              {t("Results in this response")} · {result.count}
            </p>
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          {t("Close")}
        </Button>
        {result?.nextPageToken && (
          <Button variant="outline" disabled={busy} onClick={() => void lookup(result.nextPageToken)}>
            {t("Next Page")}
          </Button>
        )}
        <Button onClick={() => void lookup()} disabled={busy || !healJobId(target)}>
          {busy ? t("Loading…") : result ? t("Refresh Status") : t("Query")}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
