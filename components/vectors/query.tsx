"use client"

import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiSearchLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { Textarea } from "@/components/ui/textarea"
import { NativeSelect } from "@/components/ui/native-select"
import { useAdmin } from "@/contexts/api-context"
import type { KeyQuery } from "@/lib/admin-vector-query"
import { EmptyState } from "@/components/empty-state"
import { enabledFields, makeQuery, type Mode, type QueryForm } from "@/lib/vectors/model"
import type { Query, VectorClient } from "@/lib/vectors/client"
import { Failure, FormDialog, JsonView, More, usePages, useResource } from "./shared"
import { VectorRows, type RowActions } from "./vector-rows"

function QueryResults({
  query,
  mode,
  source,
  ...actions
}: RowActions & { query: Query | KeyQuery; mode: Mode; source?: string }) {
  const { t } = useTranslation()
  const { client } = actions
  const [preview, setPreview] = useState(false)
  const page = usePages(
    useCallback(
      async (nextToken: string | undefined, signal: AbortSignal) => {
        if ("load" in query) return query.load(nextToken, signal)
        const data = await client.call("QueryVectors", { ...query, nextToken }, signal)
        return { items: data.vectors, nextToken: data.nextToken }
      },
      [client, query],
    ),
  )
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold" aria-live="polite">
            {t("Query results")} {page.items.length > 0 && `(${page.items.length})`}
          </h2>
          <p className="text-xs text-muted-foreground">
            {mode === "vector"
              ? t("Smaller distances are closer.")
              : mode === "text"
                ? t("Higher BM25 scores rank first.")
                : t("Ranked by fused score, highest first.")}
          </p>
        </div>
        <Button variant="outline" onClick={() => setPreview(true)}>
          {t("View request")}
        </Button>
      </div>
      {page.items.length > 0 ? (
        <VectorRows {...actions} items={page.items} mode={mode} source={source} />
      ) : !page.loading && !page.error ? (
        <EmptyState title={t("No matching vectors")} description={t("Adjust the query or metadata filter.")} />
      ) : null}
      <More page={page} />
      {preview && (
        <FormDialog
          title={t("View request")}
          description={"load" in query ? "QueryVectorsByKey" : "QueryVectors"}
          close={() => setPreview(false)}
        >
          <JsonView data={"load" in query ? query.body : query} label="JSON" />
        </FormDialog>
      )}
    </>
  )
}

function useQueryRequest(client: VectorClient, index: RowActions["index"], submitted?: QueryForm) {
  const { queryVectorsByKey } = useAdmin()
  const load = useCallback(
    (signal: AbortSignal) => makeQuery(client, index, submitted!, signal, queryVectorsByKey),
    [client, index, submitted, queryVectorsByKey],
  )
  return useResource(submitted ? load : null)
}

export function VectorQuery({ source, keys, ...actions }: RowActions & { source?: string; keys: string[] }) {
  const { t } = useTranslation()
  const { client, index } = actions
  const { read, manualKey } = actions.access
  const fields = enabledFields(index)
  const textEnabled = read && fields.length > 0
  const [draft, setDraft] = useState<QueryForm>()
  const form: QueryForm = draft ?? {
    mode: "vector",
    key: read ? (source ?? keys[0] ?? "") : undefined,
    values: "",
    field: fields[0]?.metadataKey ?? "",
    text: "",
    topK: 5,
    filter: "",
    returnMetadata: read,
  }
  const [submitted, setSubmitted] = useState<QueryForm | undefined>(source ? form : undefined)
  const request = useQueryRequest(client, index, submitted)
  const update = (patch: Partial<QueryForm>) => setDraft({ ...form, ...patch })
  const changed = submitted && JSON.stringify(form) !== JSON.stringify(submitted)
  return (
    <div className="grid min-w-0 gap-5 xl:grid-cols-[18rem_minmax(0,1fr)]">
      <form
        className="min-w-0 space-y-4 border bg-card p-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          setDraft(form)
          setSubmitted({ ...form })
        }}
      >
        <label className="grid gap-2">
          {t("Query type")}
          <NativeSelect className="w-full" value={form.mode} onChange={(e) => update({ mode: e.target.value as Mode })}>
            <option value="vector">{t("Vector search")}</option>
            <option value="text" disabled={!textEnabled}>
              {t("Full-text search")}
            </option>
            <option value="hybrid" disabled={!textEnabled}>
              {t("Hybrid search")}
            </option>
          </NativeSelect>
          {!textEnabled && read && index.dimension !== undefined && (
            <span className="text-xs text-muted-foreground">
              {index.metadataConfiguration?.textSearchConfigurations?.some((f) => f.status === "BUILDING")
                ? t("Text index is building. Refresh to check its status.")
                : t("Add a text field to enable full-text and hybrid search.")}
            </span>
          )}
        </label>
        {form.mode !== "text" && (
          <>
            {(read || manualKey) && (
              <label className="grid gap-2">
                {t("Vector source")}
                <NativeSelect
                  className="w-full"
                  value={form.key !== undefined ? "key" : "values"}
                  onChange={(e) => update({ key: e.target.value === "key" ? (source ?? keys[0] ?? "") : undefined })}
                >
                  <option value="key">{t("Existing key")}</option>
                  <option value="values">{t("Enter vector")}</option>
                </NativeSelect>
              </label>
            )}
            {form.key !== undefined ? (
              <label className="grid gap-2">
                {t("Vector key")}
                <Input
                  value={form.key}
                  onChange={(e) => update({ key: e.target.value })}
                  required
                  list="vector-keys"
                  placeholder="doc-001"
                />
                <datalist id="vector-keys">
                  {keys.map((k) => (
                    <option key={k} value={k} />
                  ))}
                </datalist>
              </label>
            ) : (
              <label className="grid gap-2">
                {t("Vector values")} (float32[])
                <Textarea
                  dir="ltr"
                  className="max-h-48 min-h-24 font-mono text-xs"
                  value={form.values}
                  onChange={(e) => update({ values: e.target.value })}
                  required
                  placeholder="[0.96, 0.13, 0.08, 0.05]"
                />
              </label>
            )}
          </>
        )}
        {form.mode !== "vector" && (
          <>
            <label className="grid gap-2">
              {t("Text field")}
              <NativeSelect className="w-full" value={form.field} onChange={(e) => update({ field: e.target.value })}>
                {fields.map((f) => (
                  <option key={f.metadataKey} value={f.metadataKey}>
                    {f.metadataKey}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="grid gap-2">
              {t("Keywords")}
              <Input value={form.text} onChange={(e) => update({ text: e.target.value })} required />
            </label>
          </>
        )}
        <label className="grid gap-2">
          Top K
          <Input
            type="number"
            min={1}
            max={10000}
            required
            value={form.topK || ""}
            onChange={(e) => update({ topK: Number(e.target.value) })}
          />
        </label>
        {read && (
          <>
            <label className="grid gap-2">
              {t("Metadata filter")} (JSON)
              <Textarea
                dir="ltr"
                className="max-h-48 font-mono text-xs"
                placeholder='{"lang":"zh"}'
                value={form.filter}
                onChange={(e) => update({ filter: e.target.value })}
              />
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={form.returnMetadata} onCheckedChange={(v) => update({ returnMetadata: v === true })} />
              {t("Return metadata")}
            </label>
          </>
        )}
        <Button className="w-full" type="submit" disabled={request.loading}>
          <RiSearchLine aria-hidden />
          {t("Run query")}
        </Button>
      </form>
      <section className="min-w-0 space-y-4">
        {changed && request.data && (
          <p role="status" className="border-s-2 border-primary ps-3 text-sm">
            {t("Inputs changed. Results reflect your previous query.")}
          </p>
        )}
        <Failure error={request.error} retry={request.reload} />
        {submitted && request.data ? (
          <QueryResults
            {...actions}
            query={request.data}
            mode={submitted.mode}
            source={submitted.mode === "text" ? undefined : submitted.key}
          />
        ) : !submitted ? (
          <EmptyState icon={<RiSearchLine />} title={t("Run a query to see results")} />
        ) : request.loading ? (
          <p role="status">{t("Loading")}</p>
        ) : null}
      </section>
    </div>
  )
}
