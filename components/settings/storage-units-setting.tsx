"use client"

import { useTranslation } from "react-i18next"
import { Field, FieldDescription, FieldTitle } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { StorageUnitSnapshot } from "@/lib/storage-unit-settings"
import type { StorageUnitSystem } from "@/lib/storage-units"

interface StorageUnitsSettingProps {
  selected: StorageUnitSystem
  status: StorageUnitSnapshot["status"]
  editable: boolean
  disabled: boolean
  onChange: (mode: StorageUnitSystem) => void
}

export function StorageUnitsSetting({ selected, status, editable, disabled, onChange }: StorageUnitsSettingProps) {
  const { t } = useTranslation()

  return (
    <Field className="grid items-center gap-4 py-6 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="space-y-1">
        <FieldTitle id="storage-units-label">{t("Storage Units")}</FieldTitle>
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
          <ToggleGroup
            variant="outline"
            className="flex-wrap"
            aria-labelledby="storage-units-label"
            aria-describedby="storage-units-description"
            value={[selected]}
            disabled={disabled}
            onValueChange={([next]) => {
              if (next === "decimal" || next === "binary") onChange(next)
            }}
          >
            <ToggleGroupItem value="decimal" className="min-h-11 sm:min-h-0">
              {t("Decimal (SI)")}
            </ToggleGroupItem>
            <ToggleGroupItem value="binary" className="min-h-11 sm:min-h-0">
              {t("Binary (IEC)")}
            </ToggleGroupItem>
          </ToggleGroup>
        ) : (
          <span className="text-sm font-medium">{selected === "decimal" ? t("Decimal (SI)") : t("Binary (IEC)")}</span>
        )}
      </div>
    </Field>
  )
}
