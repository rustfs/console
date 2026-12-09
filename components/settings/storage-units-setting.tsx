"use client"

import { useState } from "react"
import { RiSave3Line } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldTitle } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useStorageUnitSystem } from "@/contexts/storage-unit-context"
import { useMessage } from "@/lib/feedback/message"
import type { StorageUnitSystem } from "@/lib/storage-units"

export function StorageUnitsSetting() {
  const { t } = useTranslation()
  const message = useMessage()
  const { mode, canUpdate, status, saving, save, refresh } = useStorageUnitSystem()
  const [draft, setDraft] = useState<{ baseline: StorageUnitSystem; mode: StorageUnitSystem } | null>(null)
  const editable = status === "ready" && canUpdate
  const selected = editable && draft?.baseline === mode ? draft.mode : mode

  async function handleSave() {
    if (!editable || saving || selected === mode) return
    try {
      await save(selected)
      setDraft(null)
      message.success(t("Storage units saved"))
    } catch {
      setDraft(null)
      message.error(t("Failed to save storage units"))
      void refresh()
    }
  }

  return (
    <Field className="grid items-center gap-4 py-6 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="space-y-1">
        <FieldTitle id="storage-units-label">{t("Storage units")}</FieldTitle>
        <FieldDescription id="storage-units-scope">{t("Applies to everyone using this deployment.")}</FieldDescription>
        <FieldDescription id="storage-units-description" aria-live="polite">
          {selected === "decimal"
            ? t("Uses powers of 1,000 (KB, MB, GB).")
            : t("Uses powers of 1,024 (KiB, MiB, GiB).")}
        </FieldDescription>
        {status === "unavailable" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("Storage unit configuration is unavailable.")}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3 sm:justify-end">
        {status === "loading" ? (
          <span role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            {t("Loading…")}
          </span>
        ) : editable ? (
          <>
            <ToggleGroup
              variant="outline"
              className="flex-wrap"
              aria-labelledby="storage-units-label"
              aria-describedby="storage-units-scope storage-units-description"
              value={[selected]}
              disabled={saving}
              onValueChange={([next]) => {
                if (next === "decimal" || next === "binary") setDraft({ baseline: mode, mode: next })
              }}
            >
              <ToggleGroupItem value="decimal" className="min-h-11 sm:min-h-0">
                {t("Decimal (SI)")}
              </ToggleGroupItem>
              <ToggleGroupItem value="binary" className="min-h-11 sm:min-h-0">
                {t("Binary (IEC)")}
              </ToggleGroupItem>
            </ToggleGroup>
            <Button
              type="button"
              variant="outline"
              aria-label={t("Save storage units")}
              onClick={handleSave}
              disabled={saving || selected === mode}
            >
              {saving ? <Spinner className="me-2 size-4" /> : <RiSave3Line className="me-2 size-4" aria-hidden />}
              {t("Save")}
            </Button>
          </>
        ) : (
          <span className="text-sm font-medium">{mode === "decimal" ? t("Decimal (SI)") : t("Binary (IEC)")}</span>
        )}
      </div>
    </Field>
  )
}
