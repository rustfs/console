"use client"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { usePermissions } from "@/hooks/use-permissions"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import type { KvClient } from "@/lib/kv-cache/client"
import { validEntryKey } from "@/lib/kv-cache/entries"
import { useAdmin } from "@/contexts/api-context"

type Verification = { state: "reading" | "readable" | "missing" | "failed"; time: number; bytesVerified?: bigint }
export type VerificationControls = {
  canRead: (key: string) => boolean
  request: (key: string) => void
  results: ReadonlyMap<string, Verification>
}

export function useVerification(client: KvClient, bucket: string, bindingEtag?: string) {
  const admin = useAdmin()
  const { t } = useTranslation()
  const { canAction, checkAction } = usePermissions()
  const [target, setTarget] = useState<string | null>(null)
  const [results, setResults] = useState(new Map<string, Verification>())
  const active = useRef<{ key: string; controller: AbortController } | null>(null)
  useEffect(
    () => () => {
      active.current?.controller.abort()
    },
    [],
  )
  const canRead = (key: string) =>
    validEntryKey(key) && canAction("s3:GetObject", { bucket, objectKey: key, authType: "REST-HEADER" })
  const forget = (keys: string[]) => {
    const request = active.current
    if (request && keys.includes(request.key)) request.controller.abort()
    setResults((previous) => {
      const next = new Map(previous)
      for (const key of keys) next.delete(key)
      return next
    })
  }
  const read = async (key: string) => {
    if (active.current || !validEntryKey(key)) return
    setTarget(null)
    const controller = new AbortController()
    active.current = { key, controller }
    const { signal } = controller
    const record = (state: Verification["state"], bytesVerified?: bigint) => {
      if (signal.aborted) return
      const time = Date.now()
      setResults((previous) => new Map(previous).set(key, { state, time, bytesVerified }))
    }
    record("reading")
    try {
      if (!(await checkAction("s3:GetObject", { bucket, objectKey: key, authType: "REST-HEADER" }))) {
        record("failed")
        return
      }
      const result = await admin.verifyKvEntryRead(client, bucket, key, bindingEtag, signal)
      record(result.state, result.bytesVerified)
    } catch {
      record("failed")
    } finally {
      active.current = null
    }
  }
  const verify: VerificationControls = { canRead, request: setTarget, results }
  const busy = Array.from(results.values()).some((r) => r.state === "reading")
  const confirmation = (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) setTarget(null)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("kvCache.verifyTitle")}</DialogTitle>
          <DialogDescription>{t("kvCache.verifyCost")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <p className="text-sm font-semibold break-all">{bucket}</p>
          <code dir="ltr" className="block text-xs break-all whitespace-pre-wrap">
            {target}
          </code>
          {busy && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("kvCache.waitRead")}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setTarget(null)}>
            {t("Cancel")}
          </Button>
          <Button disabled={!target || !canRead(target) || busy} onClick={() => target && void read(target)}>
            {t("kvCache.verify")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return { verify, confirmation, forget }
}
