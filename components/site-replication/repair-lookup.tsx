"use client"

import { useEffect, useId, useRef, useState } from "react"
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
import { Input } from "@/components/ui/input"
import { useSiteReplication } from "@/hooks/use-site-replication"
import { formatDateTime } from "@/lib/functions"
import { legacyRepairId } from "@/lib/site-replication-operations"

export function SiteRepairLookup() {
  const { t } = useTranslation()
  const { getLegacySiteRepair } = useSiteReplication()
  const formId = useId()
  const pending = useRef<AbortController | null>(null)
  const [value, setValue] = useState("")
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof getLegacySiteRepair>>>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  useEffect(() => () => pending.current?.abort(), [])

  function reset(id: string) {
    pending.current?.abort()
    pending.current = null
    setLoading(false)
    setReceipt(undefined)
    setError("")
    setValue(id)
  }

  async function lookup() {
    if (pending.current) return
    reset(value)
    if (!legacyRepairId(value)) {
      setError(t("Enter a valid operation ID."))
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    try {
      const result = await getLegacySiteRepair(value, controller.signal)
      if (!controller.signal.aborted) setReceipt(result)
    } catch {
      if (!controller.signal.aborted)
        setError(t("Could not read the repair status. Check the operation ID and your permissions."))
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null
        setLoading(false)
      }
    }
  }

  const labels = {
    running: t("Running"),
    failed: t("Failed Status"),
    partial: t("Partially completed"),
    success: t("Success Status"),
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) reset("")
      }}
    >
      <DialogTrigger render={<Button variant="outline" />}>{t("Repair status")}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Legacy site repair (v3)")}</DialogTitle>
          <DialogDescription>
            {t(
              "Enter the operation ID from rc or madmin. You can only check status here. Use the original client to resume the repair.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            className="space-y-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault()
              void lookup()
            }}
          >
            <label className="grid gap-2">
              {t("Operation ID")}
              <Input
                autoComplete="off"
                spellCheck={false}
                required
                value={value}
                onChange={(event) => reset(event.target.value)}
              />
            </label>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            {receipt && (
              <dl role="status" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                <dt className="text-muted-foreground">{t("Status")}</dt>
                <dd>{labels[receipt.status]}</dd>
                {receipt.updatedAt && (
                  <>
                    <dt className="text-muted-foreground">{t("Updated At")}</dt>
                    <dd>{formatDateTime(receipt.updatedAt)}</dd>
                  </>
                )}
              </dl>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button type="submit" form={formId} disabled={loading || !value.trim()}>
            {loading ? t("Loading") : t("Search")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
