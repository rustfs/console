"use client"

import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"

interface Props {
  label: string
  id: string
  onOpen: (name: string) => void | Promise<void>
}

export function ResourceLookup({ id, label, onOpen }: Props) {
  const { t } = useTranslation()
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  const open = async () => {
    if (busy || !name.trim()) return
    setBusy(true)
    setError(false)
    try {
      await onOpen(name.trim())
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="space-y-3"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault()
        void open()
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id={id}
            name={id}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(false)
            }}
            className="sm:max-w-sm"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            required
          />
          <Button type="submit" variant="outline" disabled={busy || !name.trim()}>
            {busy && <Spinner className="size-4" />}
            {t("Open")}
          </Button>
        </div>
      </Field>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t("Failed to get data")}
        </p>
      )}
    </form>
  )
}
