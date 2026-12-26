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
import { useApi } from "@/contexts/api-context"
import { usePermissions } from "@/hooks/use-permissions"
import type { ApiClient } from "@/lib/api-client"
import { canQueryLegacyHeal, queryLegacyHeal, type LegacyHealStatus, type LegacyHealTarget } from "@/lib/legacy-heal"

export function LegacyHealDialog() {
  const { t } = useTranslation()
  const api = useApi()
  const [openedFor, setOpenedFor] = useState<ApiClient>()
  const open = openedFor === api
  return (
    <Dialog open={open} onOpenChange={(next) => setOpenedFor(next ? api : undefined)}>
      <DialogTrigger render={<Button variant="outline" className="min-h-11 sm:min-h-0" />}>
        {t("Legacy heal status")}
      </DialogTrigger>
      {open && <HealLookup api={api} close={() => setOpenedFor(undefined)} />}
    </Dialog>
  )
}

function HealLookup({ api, close }: { api: ApiClient; close: () => void }) {
  const { t } = useTranslation()
  const { checkAction, hasUnavailableChecks } = usePermissions()
  const [target, setTarget] = useState<LegacyHealTarget>({ clientToken: "", bucket: "", prefix: "" })
  const [result, setResult] = useState<LegacyHealStatus>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  function change(key: keyof LegacyHealTarget, value: string) {
    setTarget((current) => ({ ...current, [key]: value }))
    setResult(undefined)
    setError("")
  }

  async function lookup() {
    if (request.current || !canQueryLegacyHeal(target)) return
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
      const next = await queryLegacyHeal(api, target, signal, result?.sinceSeq)
      if (!signal.aborted) setResult(next)
    } catch (cause) {
      if (signal.aborted) return
      setResult(undefined)
      const denied = cause && typeof cause === "object" && "status" in cause && cause.status === 403
      setError(denied ? t("Access Denied") : t("Failed to fetch data"))
    } finally {
      request.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  const state = {
    running: t("Running"),
    stopped: t("Stopped"),
    finished: t("Completed Status"),
    notFound: t("Heal task not found or expired."),
  }
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t("Legacy heal status")}</DialogTitle>
        <DialogDescription>
          <span className="mb-1 block">Admin v3 · {t("Read only")}</span>
          {t("Use the original bucket and prefix. Leave both blank for a cluster-wide heal.")}
        </DialogDescription>
      </DialogHeader>
      <DialogBody aria-busy={busy} className="space-y-4">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="heal-token">clientToken</FieldLabel>
            <Input
              id="heal-token"
              type="password"
              autoComplete="off"
              placeholder="UUID"
              required
              disabled={busy}
              value={target.clientToken}
              onChange={(event) => change("clientToken", event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="heal-bucket">{t("Bucket")}</FieldLabel>
            <Input
              id="heal-bucket"
              autoComplete="off"
              disabled={busy}
              value={target.bucket}
              onChange={(event) => change("bucket", event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="heal-prefix">{t("Prefix")}</FieldLabel>
            <Input
              id="heal-prefix"
              autoComplete="off"
              disabled={busy}
              value={target.prefix}
              onChange={(event) => change("prefix", event.target.value)}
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
            {result.state !== "notFound" && (
              <p className="text-muted-foreground">
                {t("Results in this response")} · {result.count}
                {result.truncated && <> · {t("Some results are no longer available.")}</>}
              </p>
            )}
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={close}>
          {t("Close")}
        </Button>
        <Button onClick={() => void lookup()} disabled={busy || !canQueryLegacyHeal(target)}>
          {busy ? t("Loading…") : result ? t("Refresh Status") : t("Query")}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
