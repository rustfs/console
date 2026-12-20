"use client"

import { useEffect, useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { useMessage } from "@/lib/feedback/message"
import type { InputVector, Vector, VectorClient } from "@/lib/vectors/client"
import {
  checkedRecords,
  existingKeys,
  indexScope,
  object,
  parseJson,
  parseObject,
  type QueryTarget,
} from "@/lib/vectors/model"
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
  const target = `${index.vectorBucketName} / ${index.indexName}`
  const warning = useId()
  const [mode, setMode] = useState("one")
  const [key, setKey] = useState(row?.key ?? "")
  const [values, setValues] = useState(row?.data ? JSON.stringify(row.data.float32) : "")
  const [metadata, setMetadata] = useState(row?.metadata ? JSON.stringify(row.metadata, null, 2) : "")
  const [batch, setBatch] = useState("")
  const [preview, setPreview] = useState<{ vectors: InputVector[]; matches: string[] | null }>()
  const [replace, setReplace] = useState(false)
  const summary = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (preview) summary.current?.focus()
  }, [preview])

  async function review() {
    const input =
      mode === "one"
        ? [{ key, data: { float32: parseJson(values) }, metadata: metadata.trim() ? parseObject(metadata) : undefined }]
        : parseJson(batch)
    const vectors = checkedRecords(input, index)
    let matches: string[] | null = null
    if (canRead) {
      const keys = vectors.map((v) => v.key)
      try {
        matches = await existingKeys(client, index, keys)
      } catch (error) {
        if (!object(error) || error.status !== 403) throw error
      }
    }
    setPreview({ vectors, matches })
  }

  async function write() {
    if (!preview || !replace) return
    setReplace(false)
    await client.call("PutVectors", { ...indexScope(index), vectors: preview.vectors })
    message.success(t("Vectors written: {count}", { count: preview.vectors.length }))
    saved()
  }

  function back() {
    setPreview(undefined)
    setReplace(false)
  }

  return (
    <FormDialog
      title={preview ? t("Review write") : row ? t("Edit vector") : t("Write vectors")}
      description={index.dimension ? `${target} · ${index.dimension} × float32 · ${index.distanceMetric}` : target}
      close={close}
      submit={preview ? t("Confirm write") : t("Review write")}
      disabled={!!preview && !replace}
      onSubmit={preview ? write : review}
      onBack={preview ? back : undefined}
    >
      {preview ? (
        <>
          <div
            ref={summary}
            tabIndex={-1}
            className="space-y-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <p className="font-medium break-all">
              {preview.vectors.length === 1 ? (
                <>
                  {t("Vector key")} · <bdi>{preview.vectors[0].key}</bdi>
                </>
              ) : (
                t("Vectors to write: {count}", { count: preview.vectors.length })
              )}
            </p>
            {preview.matches === null ? (
              <p>{t("Checking existing keys requires GetVectors permission.")}</p>
            ) : preview.matches.length ? (
              <p className="break-all text-destructive">
                {t("Matching keys found: {count} ({keys})", {
                  count: preview.matches.length,
                  keys: preview.matches.slice(0, 3).join(", ") + (preview.matches.length > 3 ? "…" : ""),
                })}
              </p>
            ) : (
              <p className="text-muted-foreground">{t("No matching keys were found during the check.")}</p>
            )}
          </div>
          <p id={warning} className="text-sm">
            {t("Writing the same key replaces its vector and all metadata.")}{" "}
            {t("This includes keys other clients add before your write takes effect.")}
          </p>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              aria-describedby={warning}
              className="mt-0.5"
              checked={replace}
              onCheckedChange={(v) => setReplace(v === true)}
            />
            {t("Allow replacement of matching records")}
          </label>
        </>
      ) : (
        <Tabs value={mode} onValueChange={setMode} className="gap-4">
          {!row && <SectionTabs tabs={{ one: t("Single vector"), batch: t("Batch JSON") }} />}
          <TabsContent value="one" className="space-y-4">
            <label className="grid gap-2 text-sm">
              {t("Vector key")}
              <Input
                autoFocus={!row}
                disabled={!!row}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                required
                placeholder="doc-001"
              />
            </label>
            <label className="grid gap-2 text-sm">
              {t("Vector values")} (float32[])
              <Textarea
                autoFocus={!!row}
                className="max-h-48 min-h-24 font-mono text-xs"
                dir="ltr"
                required
                value={values}
                onChange={(e) => setValues(e.target.value)}
                placeholder="[0.96, 0.13, 0.08, 0.05]"
              />
            </label>
            <label className="grid gap-2 text-sm">
              {t("Metadata")} (JSON)
              <Textarea
                className="max-h-48 min-h-24 font-mono text-xs"
                dir="ltr"
                value={metadata}
                onChange={(e) => setMetadata(e.target.value)}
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
                  onClick={() => setBatch(JSON.stringify(sampleVectors(index.dimension!), null, 2))}
                >
                  {t("Fill 8 examples")}
                </Button>
              )}
            </div>
            <Textarea
              autoFocus
              className="max-h-80 min-h-56 font-mono text-xs"
              dir="ltr"
              required
              aria-label={t("Batch JSON")}
              value={batch}
              onChange={(e) => setBatch(e.target.value)}
              placeholder='[{"key":"doc-001","data":{"float32":[0.96,0.13,0.08,0.05]},"metadata":{"lang":"zh"}}]'
            />
          </TabsContent>
        </Tabs>
      )}
    </FormDialog>
  )
}
