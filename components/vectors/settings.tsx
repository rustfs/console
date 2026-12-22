"use client"

import { useCallback, useState } from "react"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import { useMessage } from "@/lib/feedback/message"
import type { BucketInfo, IndexInfo, TextField, VectorClient } from "@/lib/vectors/client"
import {
  deleteVectorBucket,
  indexScope,
  parseObject,
  vectorHref,
  VectorInputError,
  type QueryTarget,
} from "@/lib/vectors/model"
import { Failure, FormDialog, Identifier, useAccess, useDelete, useResource } from "./shared"
import type { IndexAccess } from "@/lib/vectors/access"
import { TextConfig } from "./create-dialog"

type Resource = { client: VectorClient; arn: string }
type BucketProps = Resource & { bucket: string }

function Properties({ resource }: { resource: BucketInfo | IndexInfo }) {
  const { t, i18n } = useTranslation()
  const encryption = resource.encryptionConfiguration
  const items = [
    [t("Created"), new Date(resource.creationTime * 1000).toLocaleString(i18n.resolvedLanguage)],
    [t("Encryption"), encryption?.sseType ?? t("Default")],
    [t("KMS key ARN"), encryption?.kmsKeyArn],
    [t("Index mode"), "indexName" in resource ? resource.indexMode : resource.defaultIndexMode],
    ...("indexName" in resource
      ? [
          [t("Data type"), resource.dataType],
          [t("Dimension"), resource.dimension],
          [t("Distance metric"), resource.distanceMetric],
          [
            t("Non-filterable metadata keys"),
            resource.metadataConfiguration?.nonFilterableMetadataKeys?.join(", ") || "—",
          ],
        ]
      : []),
  ]
  return (
    <dl className="divide-y border text-sm">
      {items.map(
        ([label, value]) =>
          value != null && (
            <div key={label} className="grid gap-2 px-4 py-3 sm:grid-cols-[14rem_1fr]">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-all">{value}</dd>
            </div>
          ),
      )}
    </dl>
  )
}

export function BucketSettings({ client, bucket, arn, deleted }: BucketProps & { deleted: () => void }) {
  const { t } = useTranslation()
  const { can } = useAccess()
  const remove = useDelete()
  const load = useCallback(
    async (signal: AbortSignal) =>
      (await client.call("GetVectorBucket", { vectorBucketName: bucket }, signal)).vectorBucket,
    [client, bucket],
  )
  const details = useResource(can("GetVectorBucket", arn) ? load : null)
  return (
    <div className="space-y-4">
      <Failure error={details.error} retry={details.reload} />
      {details.loading && <Spinner />}
      {details.data && <Properties resource={details.data} />}
      {can("DeleteVectorBucket", arn) && (
        <Button
          variant="destructive"
          onClick={() =>
            remove(t("Delete vector bucket"), bucket, async () => {
              await deleteVectorBucket(client, bucket)
              deleted()
            })
          }
        >
          {t("Delete vector bucket")}
        </Button>
      )}
    </div>
  )
}

export function BucketPolicy({ client, bucket, arn }: BucketProps) {
  const { t } = useTranslation()
  const { can } = useAccess()
  const message = useMessage()
  const remove = useDelete()
  const [draft, setDraft] = useState<string>()
  const policy = useResource(
    useCallback(
      async (signal: AbortSignal) => {
        try {
          return (await client.call("GetVectorBucketPolicy", { vectorBucketName: bucket }, signal)).policy || ""
        } catch (e) {
          if (e instanceof Error && "status" in e && e.status === 404 && /policy/i.test(e.message)) return ""
          throw e
        }
      },
      [client, bucket],
    ),
  )
  if (policy.loading) return <Spinner />
  if (policy.error) return <Failure error={policy.error} retry={policy.reload} />
  return (
    <div className="space-y-4">
      {policy.data ? (
        <pre className="max-h-96 overflow-auto border bg-muted/40 p-3 text-xs whitespace-pre-wrap break-all" dir="ltr">
          {policy.data}
        </pre>
      ) : (
        <p className="text-sm text-muted-foreground">{t("No bucket policy")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {can("PutVectorBucketPolicy", arn) && (
          <Button onClick={() => setDraft(policy.data || '{"Version":"2012-10-17","Statement":[]}')}>
            {t("Edit policy")}
          </Button>
        )}
        {policy.data && can("DeleteVectorBucketPolicy", arn) && (
          <Button
            variant="destructive"
            onClick={() =>
              remove(t("Delete bucket policy"), bucket, async () => {
                await client.call("DeleteVectorBucketPolicy", { vectorBucketName: bucket })
                policy.reload()
              })
            }
          >
            {t("Delete bucket policy")}
          </Button>
        )}
      </div>
      {draft !== undefined && (
        <FormDialog
          title={t("Edit policy")}
          description={bucket}
          submit={t("Save")}
          close={() => setDraft(undefined)}
          onSubmit={async () => {
            parseObject(draft)
            if (new TextEncoder().encode(draft).length > 20480)
              throw new VectorInputError("Policy size must not exceed 20 KiB.")
            await client.call("PutVectorBucketPolicy", { vectorBucketName: bucket, policy: draft })
            message.success(t("Saved successfully"))
            setDraft(undefined)
            policy.reload()
          }}
        >
          <Textarea
            className="min-h-60 font-mono"
            dir="ltr"
            aria-label={t("Bucket policy")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            required
          />
        </FormDialog>
      )}
    </div>
  )
}

export function ResourceTags({ client, arn }: Resource) {
  const { t } = useTranslation()
  const { can } = useAccess()
  const remove = useDelete()
  const [draft, setDraft] = useState<{ key: string; value: string; edit: boolean }>()
  const tags = useResource(
    useCallback(async (signal: AbortSignal) => (await client.getTags(arn, signal)).tags ?? {}, [client, arn]),
  )
  const entries = Object.entries(tags.data ?? {})
  if (tags.loading) return <Spinner />
  if (tags.error) return <Failure error={tags.error} retry={tags.reload} />
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{t("Tags")}</h3>
        {can("TagResource", arn) && (
          <Button
            variant="outline"
            disabled={entries.length >= 50}
            onClick={() => setDraft({ key: "", value: "", edit: false })}
          >
            {t("Add tag")}
          </Button>
        )}
      </div>
      {entries.length ? (
        <dl className="divide-y border text-sm">
          {entries.map(([key, value]) => (
            <div className="flex flex-wrap items-center gap-3 p-3" key={key}>
              <dt className="flex-1 break-all font-mono">{key}</dt>
              <dd className="flex-1 break-all">{value}</dd>
              <dd>
                {can("TagResource", arn) && (
                  <Button size="sm" variant="ghost" onClick={() => setDraft({ key, value, edit: true })}>
                    {t("Edit")}
                  </Button>
                )}
                {can("UntagResource", arn) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() =>
                      remove(t("Delete tag"), key, async () => {
                        await client.untag(arn, [key])
                        tags.reload()
                      })
                    }
                  >
                    {t("Delete")}
                  </Button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">{t("No tags")}</p>
      )}
      {draft && (
        <FormDialog
          title={draft.edit ? t("Edit tag") : t("Add tag")}
          description={arn}
          close={() => setDraft(undefined)}
          submit={t("Save")}
          onSubmit={async () => {
            if (!draft.edit && Object.hasOwn(tags.data ?? {}, draft.key))
              throw new VectorInputError("Tag key already exists.")
            await client.tag(arn, { [draft.key]: draft.value })
            setDraft(undefined)
            tags.reload()
          }}
        >
          <label className="grid gap-2 text-sm">
            {t("Tag Key")}
            <Input
              required
              maxLength={128}
              disabled={draft.edit}
              value={draft.key}
              onChange={(e) => setDraft({ ...draft, key: e.target.value })}
            />
          </label>
          <label className="grid gap-2 text-sm">
            {t("Tag Value")}
            <Input
              maxLength={256}
              value={draft.value}
              onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            />
          </label>
        </FormDialog>
      )}
    </section>
  )
}

function IndexDetails({ client, index, reload }: { client: VectorClient; index: IndexInfo; reload: () => void }) {
  const { t } = useTranslation()
  const { can } = useAccess()
  const remove = useDelete()
  const [field, setField] = useState<TextField>()
  const config = index.metadataConfiguration?.textSearchConfigurations ?? []
  const building = config.some((f) => f.status === "BUILDING")
  const edit = can("UpdateMetadataConfiguration", index.indexArn)
  return (
    <>
      <Properties resource={index} />
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t("Full-text search")}</h3>
          {edit && (
            <Button
              variant="outline"
              disabled={building || config.length >= 10}
              onClick={() => setField({ metadataKey: "", language: "en" })}
            >
              {t("Add text field")}
            </Button>
          )}
        </div>
        {building && (
          <p className="text-sm text-muted-foreground">{t("Text index is building. Refresh to check its status.")}</p>
        )}
        {config.length ? (
          config.map((f) => (
            <div key={f.metadataKey} className="flex flex-wrap items-center gap-4 border p-3 text-sm">
              <code className="flex-1 break-all">{f.metadataKey}</code>
              <span>{f.language}</span>
              <span>{f.status || t("Unknown")}</span>
              {edit && (
                <Button
                  size="sm"
                  disabled={building}
                  variant="ghost"
                  className="text-destructive"
                  onClick={() =>
                    remove(t("Remove text field"), f.metadataKey, async () => {
                      await client.call("UpdateMetadataConfiguration", {
                        ...indexScope(index),
                        delete: { textSearchConfigurations: [{ metadataKey: f.metadataKey }] },
                      })
                      reload()
                    })
                  }
                >
                  {t("Remove")}
                </Button>
              )}
            </div>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("Add a text field to enable full-text and hybrid search.")}
          </p>
        )}
        {field && (
          <FormDialog
            title={t("Add text field")}
            description={index.indexName}
            close={() => setField(undefined)}
            submit={t("Add")}
            onSubmit={async () => {
              await client.call("UpdateMetadataConfiguration", {
                ...indexScope(index),
                add: { textSearchConfigurations: [field] },
              })
              setField(undefined)
              reload()
            }}
          >
            <TextConfig value={field} onChange={setField} />
          </FormDialog>
        )}
      </section>
    </>
  )
}

export function IndexSettings({
  client,
  index,
  info,
  access,
  reload,
}: {
  client: VectorClient
  index: QueryTarget
  info?: IndexInfo
  access: IndexAccess
  reload: () => void
}) {
  const { t } = useTranslation()
  const remove = useDelete()
  const router = useRouter()
  return (
    <div className="space-y-6">
      <Identifier value={index.indexArn} />
      {info && <IndexDetails client={client} index={info} reload={reload} />}
      {access.tags && <ResourceTags client={client} arn={index.indexArn} />}
      {access.remove && (
        <Button
          variant="destructive"
          onClick={() =>
            remove(t("Delete index and all vectors"), index.indexName, async () => {
              await client.call("DeleteIndex", indexScope(index))
              router.replace(vectorHref(index.vectorBucketName))
            })
          }
        >
          {t("Delete index")}
        </Button>
      )}
    </div>
  )
}
