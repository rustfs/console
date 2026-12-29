import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  RiAddBoxLine,
  RiAddLine,
  RiCodeBoxLine,
  RiDeleteBin5Line,
  RiFileTextLine,
  RiLockLine,
  RiMagicLine,
  RiQuestionLine,
} from "@remixicon/react"
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  expansionRowErrors,
  generatePoolExpression,
  suggestPoolExpression,
  updateExpansionRows,
  type ExpansionDraft,
  type PoolExpressionFields,
} from "@/lib/expansion-draft"
import type { PoolMaintenanceStatus } from "@/lib/pool-operations"
import { scheduleMicrotask } from "@/lib/schedule-microtask"

const linkStyle = "h-auto min-h-11 gap-1 px-0 py-1 sm:min-h-6"
const readOnlyStyle = "flex min-w-0 items-center gap-2 bg-muted px-3 py-3 text-xs text-muted-foreground"

function ConfigurationHelp() {
  const { t } = useTranslation()
  return (
    <Dialog>
      <DialogTrigger render={<Button type="button" variant="link" className={linkStyle} />}>
        <RiQuestionLine aria-hidden="true" />
        {t("Configuration help")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Configure storage pools")}</DialogTitle>
          <DialogDescription>
            {t("Keep existing pools in order. Each new pool must match the current drives per set and erasure parity.")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          <div className="space-y-2">
            <h3 className="font-semibold">{t("Append new pools")}</h3>
            <p>
              {t(
                "Keep the current pools and enter one new pool per row. This example adds four nodes with four disks each.",
              )}
            </p>
            <code dir="ltr" className="block break-all bg-muted p-3 text-xs">
              {"https://node{5...8}:9000/data{1...4}"}
            </code>
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold">{t("Full expression")}</h3>
            <p>{t("Keep existing pools in their original order and append new pools at the end.")}</p>
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold">{t("Read config file")}</h3>
            <p>{t("Prepare the same target configuration on each node. Preflight checks that the files agree.")}</p>
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose data-slot="button" render={<Button type="button" variant="outline" />}>
            {t("Close")}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ExpressionGenerator({
  initial,
  disabled,
  onInsert,
}: {
  initial: PoolExpressionFields
  disabled: boolean
  onInsert: (expression: string) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [fields, setFields] = useState(initial)
  const { expression, nodeCount, disksPerNode, errors } = generatePoolExpression(fields)
  const messages = {
    host: t("Use letters, numbers, dots or hyphens. Start with a letter or number."),
    path: t("Enter an absolute path without spaces or relative segments."),
    protocol: t("Select HTTP or HTTPS."),
    port: t("Enter a port from 1 to 65535."),
    number: t("Enter a non-negative whole number."),
    order: t("The end must be at least the start."),
    nodes: t("Use at most 1024 nodes."),
    disks: t("Use at most 10000 disks per node."),
    endpoints: t("Use at most 16384 disks in total."),
  }

  function input(name: Exclude<keyof PoolExpressionFields, "protocol">, label: string) {
    const fieldId = `${id}-${name}`
    const error = errors[name]
    const prefix = name === "host" || name === "path"
    return (
      <div className={prefix ? "col-span-2 min-w-0 space-y-2 sm:col-span-1" : "min-w-0 space-y-2"}>
        <Label htmlFor={fieldId} className="leading-4">
          {label}
        </Label>
        <Input
          id={fieldId}
          name={name}
          className="h-11 sm:h-10"
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          inputMode={prefix ? "text" : "numeric"}
          value={fields[name]}
          required
          aria-invalid={!!error}
          aria-describedby={error ? `${fieldId}-error` : undefined}
          onChange={(event) => setFields({ ...fields, [name]: event.target.value })}
        />
        {error && (
          <p role="alert" id={`${fieldId}-error`} className="text-xs text-destructive">
            {messages[error]}
          </p>
        )}
      </div>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setFields(initial)
        setOpen(next)
      }}
    >
      <DialogTrigger disabled={disabled} render={<Button type="button" variant="link" className={linkStyle} />}>
        <RiMagicLine aria-hidden="true" />
        {t("Generate expression")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Generate pool expression")}</DialogTitle>
          <DialogDescription>{t("Use consecutive numbers for host names and disk paths.")}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (disabled || !expression) return
            onInsert(expression)
            setOpen(false)
          }}
        >
          <DialogBody className="space-y-5">
            <fieldset className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-[1.6fr_1fr_1fr]">
              <legend className="sr-only">{t("Nodes")}</legend>
              {input("host", t("Host prefix"))}
              {input("hostStart", t("Start number"))}
              {input("hostEnd", t("End number"))}
            </fieldset>
            <fieldset className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-[1.6fr_1fr_1fr]">
              <legend className="sr-only">{t("Disks")}</legend>
              {input("path", t("Disk path prefix"))}
              {input("diskStart", t("Start number"))}
              {input("diskEnd", t("End number"))}
            </fieldset>
            <div className="grid min-w-0 grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor={`${id}-protocol`} className="leading-4">
                  {t("Protocol")}
                </Label>
                <NativeSelect
                  id={`${id}-protocol`}
                  name="protocol"
                  className="w-full [&_select]:h-11 sm:[&_select]:h-10"
                  value={fields.protocol}
                  onChange={(event) => setFields({ ...fields, protocol: event.target.value })}
                >
                  <NativeSelectOption value="https">https</NativeSelectOption>
                  <NativeSelectOption value="http">http</NativeSelectOption>
                </NativeSelect>
              </div>
              {input("port", t("Port"))}
            </div>
            <div className="space-y-2" aria-live="polite">
              <h3 className="text-sm font-semibold">{t("Expression preview")}</h3>
              {expression ? (
                <>
                  <code dir="ltr" className="block break-all bg-muted p-3 text-xs">
                    {expression}
                  </code>
                  <p className="text-xs text-muted-foreground">
                    {t("Nodes: {nodes}. Disks per node: {disks}. Check the configuration after inserting.", {
                      nodes: nodeCount,
                      disks: disksPerNode,
                    })}
                  </p>
                </>
              ) : (
                <p className="text-xs text-destructive">
                  {t("Correct the highlighted fields to preview the expression.")}
                </p>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose
              data-slot="button"
              render={<Button type="button" variant="outline" className="h-11 sm:h-10" />}
            >
              {t("Cancel")}
            </DialogClose>
            <Button className="h-11 sm:h-10" type="submit" disabled={disabled || !expression}>
              {t("Insert new pool")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface ExpansionEditorProps {
  draft: ExpansionDraft
  onChange: (next: ExpansionDraft) => void
  status: Pick<PoolMaintenanceStatus, "activeVolumes" | "configFilePath">
  disabled: boolean
}

export function ExpansionEditor({ draft, onChange, status, disabled }: ExpansionEditorProps) {
  const { t } = useTranslation()
  const id = useId()
  const { activeVolumes } = status
  const { rows } = draft
  const errors = expansionRowErrors(rows, activeVolumes)
  const messages = {
    empty: t("Enter a new pool expression."),
    syntax: t("Enter one pool per row. Use the full expression for quoted paths with spaces."),
    duplicate: t("This pool is already included. Enter a different expression."),
  }
  const methods = [
    { mode: "append", title: t("Append new pools"), icon: RiAddBoxLine },
    { mode: "full", title: t("Full expression"), icon: RiCodeBoxLine },
    { mode: "file", title: t("Read config file"), icon: RiFileTextLine },
  ]
  const suggestion = suggestPoolExpression(activeVolumes, rows)
  const example = generatePoolExpression(suggestion).expression ?? undefined

  function setRows(updated: string[], focus?: number) {
    onChange(updateExpansionRows(draft, activeVolumes, updated))
    if (focus !== undefined) scheduleMicrotask(() => document.getElementById(`${id}-pool-${focus}`)?.focus())
  }

  function insert(expression: string) {
    const blank = rows.findIndex((row) => !row.trim())
    setRows(blank < 0 ? [...rows, expression] : rows.map((row, i) => (i === blank ? expression : row)))
  }

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h2 className="text-base font-semibold">{t("Expansion configuration")}</h2>
        <ConfigurationHelp />
      </div>
      <Tabs
        value={draft.mode}
        className="min-w-0 gap-5"
        onValueChange={(mode) => {
          if (mode === "append" || mode === "full" || mode === "file") onChange({ ...draft, mode })
        }}
      >
        <TabsList
          variant="line"
          aria-label={t("Configuration method")}
          className="w-full justify-between gap-x-2 border-b p-0 group-data-horizontal/tabs:h-auto sm:justify-start sm:gap-x-5"
        >
          {methods
            .filter(({ mode }) => mode !== "append" || activeVolumes.length > 0)
            .map(({ mode, title, icon: Icon }) => (
              <TabsTrigger
                key={mode}
                value={mode}
                disabled={disabled}
                className="h-auto min-h-11 min-w-0 flex-initial border-0 px-0 py-2 whitespace-normal text-muted-foreground after:bg-primary group-data-horizontal/tabs:after:-bottom-px data-active:font-semibold data-active:text-primary sm:min-h-10 dark:data-active:text-primary"
              >
                <Icon className="size-4" aria-hidden="true" />
                <span className="min-w-0 wrap-anywhere">{title}</span>
              </TabsTrigger>
            ))}
        </TabsList>
        <TabsContent value={draft.mode} key={draft.mode} className="min-w-0 space-y-4">
          {draft.mode === "append" && (
            <>
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">{t("Existing pools")}</h3>
                  <span className="text-muted-foreground">{t("Original order preserved")}</span>
                </div>
                {activeVolumes.length ? (
                  <ul className="space-y-1">
                    {activeVolumes.map((volume, index) => (
                      <li className={readOnlyStyle} key={index}>
                        <RiLockLine className="size-4 shrink-0" aria-hidden="true" />
                        <code dir="ltr" className="break-all">
                          {volume}
                        </code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p role="alert" className="text-destructive">
                    {t("Current pool expressions unavailable. Refresh to try again.")}
                  </p>
                )}
              </div>
              <fieldset className="min-w-0">
                <legend className="sr-only">{t("New pools")}</legend>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2">
                  <Label className="font-semibold" htmlFor={`${id}-pool-0`}>
                    {t("New pools")}
                  </Label>
                  <Button
                    type="button"
                    variant="link"
                    className={linkStyle}
                    disabled={disabled}
                    onClick={() => setRows([...rows, ""], rows.length)}
                  >
                    <RiAddLine aria-hidden="true" />
                    {t("Add row")}
                  </Button>
                </div>
                <div className="space-y-2">
                  {rows.map((row, index) => {
                    const fieldId = `${id}-pool-${index}`
                    const error = rows.length === 1 && !row ? null : errors[index]
                    return (
                      <div key={fieldId} className="space-y-1">
                        <div className="flex items-start gap-1">
                          <Textarea
                            id={fieldId}
                            name={`new-pool-${index}`}
                            dir="ltr"
                            rows={1}
                            autoComplete="off"
                            required
                            spellCheck={false}
                            disabled={disabled}
                            aria-label={t("New pool {number}", { number: index + 1 })}
                            aria-invalid={!!error}
                            aria-describedby={error ? `${fieldId}-error` : `${id}-hint`}
                            placeholder={example}
                            className="min-h-16 min-w-0 break-all p-3 font-mono sm:min-h-12"
                            value={row}
                            onChange={(event) =>
                              setRows(rows.map((value, i) => (i === index ? event.target.value : value)))
                            }
                          />
                          {rows.length > 1 && (
                            <Button
                              variant="ghost"
                              size="icon"
                              type="button"
                              className="size-11 sm:size-9"
                              disabled={disabled}
                              aria-label={t("Remove pool row {number}", { number: index + 1 })}
                              onClick={() =>
                                setRows(
                                  rows.filter((_, i) => i !== index),
                                  Math.min(index, rows.length - 2),
                                )
                              }
                            >
                              <RiDeleteBin5Line aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                        {error && (
                          <p id={`${fieldId}-error`} role="alert" className="text-destructive">
                            {messages[error]}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2">
                  <p id={`${id}-hint`} className="text-muted-foreground">
                    {t("Enter one new pool per row. Consecutive ranges are supported.")}
                  </p>
                  <ExpressionGenerator disabled={disabled} initial={suggestion} onInsert={insert} />
                </div>
              </fieldset>
            </>
          )}
          {draft.mode === "full" && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-full`} className="font-semibold">
                {t("Target RUSTFS_VOLUMES")}
              </Label>
              <Textarea
                id={`${id}-full`}
                name="volumesSpec"
                rows={4}
                dir="ltr"
                className="min-h-32 break-all p-3 font-mono"
                spellCheck={false}
                autoComplete="off"
                disabled={disabled}
                required
                aria-invalid={!draft.full.trim()}
                aria-describedby={`${id}-full-hint`}
                value={draft.full}
                onChange={(event) => onChange({ ...draft, full: event.target.value })}
              />
              <p
                id={`${id}-full-hint`}
                role={!draft.full.trim() ? "alert" : undefined}
                className={draft.full.trim() ? "text-muted-foreground" : "text-destructive"}
              >
                {draft.full.trim()
                  ? t("Keep existing pools in their original order and append new pools at the end.")
                  : t("Enter the full target expression.")}
              </p>
            </div>
          )}
          {draft.mode === "file" && (
            <>
              <div className="space-y-2">
                <h3 className="font-semibold">{t("Server Config File")}</h3>
                <div className={readOnlyStyle}>
                  <RiFileTextLine className="size-4 shrink-0" aria-hidden="true" />
                  <code dir="ltr" className="break-all">
                    {status.configFilePath || t("Unknown")}
                  </code>
                </div>
              </div>
              <p className="text-muted-foreground">
                {t(
                  "The server reads its configuration file directly. Keep existing pools in order and append new pools on every node.",
                )}
              </p>
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
