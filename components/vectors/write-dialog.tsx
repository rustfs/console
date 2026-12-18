"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { useMessage } from "@/lib/feedback/message"
import type { Vector, VectorClient } from "@/lib/vectors/client"
import { checkedRecords, existingKeys, indexScope, parseJson, parseObject, type QueryTarget } from "@/lib/vectors/model"
import { sampleVectors } from "@/lib/vectors/examples"
import { FormDialog, SectionTabs, useAccess } from "./shared"

export function WriteDialog({
  client,
  index,
  row,
  close,
  saved,
}: {
  client: VectorClient
  index: QueryTarget
  row?: Vector
  close: () => void
  saved: () => void
}) {
  const { t } = useTranslation()
  const message = useMessage()
  const can = useAccess()
  const canRead = can("GetVectors", index.indexArn)
  const [mode, setMode] = useState("one")
  const [key, setKey] = useState(row?.key ?? "")
  const [values, setValues] = useState(row?.data ? JSON.stringify(row.data.float32) : "")
  const [metadata, setMetadata] = useState(row?.metadata ? JSON.stringify(row.metadata, null, 2) : "")
  const [batch, setBatch] = useState("")
  const [matches, setMatches] = useState<string[]>([])
  const [replace, setReplace] = useState(false)
  const confirmation = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (matches.length) confirmation.current?.focus()
  }, [matches])
  const confirm = !!row || !canRead || matches.length > 0
  const update = () => {
    setMatches([])
    setReplace(false)
  }
  return (
    <FormDialog
      title={row ? t("Edit vector") : t("Write vectors")}
      description={
        index.dimension
          ? `${index.indexName} · ${index.dimension} × float32 · ${index.distanceMetric}`
          : index.indexName
      }
      close={close}
      submit={row ? t("Save") : t("Write")}
      disabled={confirm && !replace}
      onSubmit={async () => {
        const input =
          mode === "one"
            ? [
                {
                  key,
                  data: { float32: parseJson(values) },
                  metadata: metadata.trim() ? parseObject(metadata) : undefined,
                },
              ]
            : parseJson(batch)
        const vectors = checkedRecords(input, index)
        if (!replace && canRead) {
          const found = await existingKeys(
            client,
            index,
            vectors.map((v) => v.key),
          )
          if (found.length) {
            setMatches(found)
            return
          }
        }
        await client.call("PutVectors", { ...indexScope(index), vectors })
        message.success(t("Wrote {count} vectors.", { count: vectors.length }))
        saved()
      }}
    >
      <Tabs
        value={mode}
        onValueChange={(v) => {
          setMode(v)
          update()
        }}
        className="gap-4"
      >
        {!row && <SectionTabs tabs={{ one: t("Single vector"), batch: t("Batch JSON") }} />}
        <TabsContent value="one" className="space-y-4">
          <label className="grid gap-2 text-sm">
            {t("Vector key")}
            <Input
              disabled={!!row}
              value={key}
              onChange={(e) => {
                setKey(e.target.value)
                update()
              }}
              required
              placeholder="doc-001"
            />
          </label>
          <label className="grid gap-2 text-sm">
            {t("Vector values")} (float32[])
            <Textarea
              className="max-h-48 min-h-24 font-mono text-xs"
              dir="ltr"
              required
              value={values}
              onChange={(e) => {
                setValues(e.target.value)
                update()
              }}
              placeholder="[0.96, 0.13, 0.08, 0.05]"
            />
          </label>
          <label className="grid gap-2 text-sm">
            {t("Metadata")} (JSON)
            <Textarea
              className="max-h-48 min-h-24 font-mono text-xs"
              dir="ltr"
              value={metadata}
              onChange={(e) => {
                setMetadata(e.target.value)
                update()
              }}
              placeholder='{"title":"Object lifecycle","lang":"en"}'
            />
          </label>
        </TabsContent>
        <TabsContent value="batch" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">{t("Up to 500 records and 20 MiB per request.")}</span>
            {index.dimension && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setBatch(JSON.stringify(sampleVectors(index.dimension!), null, 2))
                  update()
                }}
              >
                {t("Fill 8 examples")}
              </Button>
            )}
          </div>
          <Textarea
            className="max-h-80 min-h-56 font-mono text-xs"
            dir="ltr"
            required
            aria-label={t("Batch JSON")}
            value={batch}
            onChange={(e) => {
              setBatch(e.target.value)
              update()
            }}
            placeholder='[{"key":"doc-001","data":{"float32":[0.96,0.13,0.08,0.05]},"metadata":{"lang":"zh"}}]'
          />
        </TabsContent>
      </Tabs>
      <p className="text-sm text-muted-foreground">{t("Writing the same key replaces its vector and all metadata.")}</p>
      {matches.length > 0 && (
        <p role="alert" className="break-all text-sm text-destructive">
          {t("{count} keys already exist, including {keys}.", {
            count: matches.length,
            keys: matches.slice(0, 3).join(", "),
          })}
        </p>
      )}
      {confirm && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={replace} onCheckedChange={(v) => setReplace(v === true)} />
          <span tabIndex={-1} ref={confirmation}>
            {t("Replace existing records with the same keys")}
          </span>
        </label>
      )}
    </FormDialog>
  )
}
