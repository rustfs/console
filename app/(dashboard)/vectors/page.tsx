"use client"

import { Suspense, useCallback, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiArchiveLine, RiBubbleChartLine, RiSearchLine } from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { CatalogBucketPane, CatalogLayout } from "@/components/table-catalog/bucket-pane"
import { EmptyState } from "@/components/empty-state"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { SearchInput } from "@/components/search-input"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { ResourceTable } from "@/components/vectors/resource-table"
import { useDataTable } from "@/hooks/use-data-table"
import { useAdmin, useVectorApi } from "@/contexts/api-context"
import type { IndexSummary, VectorClient } from "@/lib/vectors/client"
import { bucketArn, checkName, indexArn, vectorHref } from "@/lib/vectors/model"
import { CreateDialog } from "@/components/vectors/create-dialog"
import { VectorIndex } from "@/components/vectors/vector-index"
import { BucketSettings, BucketPolicy, ResourceTags } from "@/components/vectors/settings"
import {
  Failure,
  FormDialog,
  Identifier,
  More,
  Refresh,
  SectionTabs,
  serviceUnavailable,
  useAccess,
  usePages,
} from "@/components/vectors/shared"

export default function VectorsPage() {
  return (
    <Page>
      <Suspense fallback={<Spinner />}>
        <Vectors />
      </Suspense>
    </Page>
  )
}

function Vectors() {
  const params = useSearchParams()
  const client = useVectorApi()
  if (!client) return <Spinner />
  const bucket = params.get("bucket") || ""
  const index = params.get("index") || ""
  const tab = params.get("tab") || ""
  if (bucket && index)
    return <VectorIndex key={JSON.stringify([bucket, index])} client={client} bucket={bucket} name={index} tab={tab} />
  return <Catalog client={client} selected={bucket} tab={tab} />
}

function Catalog({ client, selected, tab }: { client: VectorClient; selected: string; tab: string }) {
  const { t } = useTranslation()
  const router = useRouter()
  const { can, canCreateBucket } = useAccess()
  const [prefix, setPrefix] = useState("")
  const [dialog, setDialog] = useState<"bucket" | "open">()
  const [bucketName, setBucketName] = useState("")
  const [indexName, setIndexName] = useState("")
  const { listBucketSummaries } = useAdmin()
  const listable = can("ListVectorBuckets")
  const buckets = usePages(
    useCallback(
      async (nextToken: string | undefined, signal: AbortSignal) => {
        // Both clients share the session's management endpoint. Tag both kinds of opaque cursors.
        const native = nextToken?.startsWith("native:")
        const page = native
          ? undefined
          : await listBucketSummaries(
              {
                view: "BASIC",
                kind: "VECTOR",
                pageSize: 100,
                search: prefix,
                pageToken: nextToken?.slice("admin:".length),
              },
              signal,
            )
        if (page) {
          const items = page.rows.map(({ Name, CreationDate, VectorBucketArn }) => {
            if (!VectorBucketArn || VectorBucketArn !== bucketArn(client.region, Name))
              throw new Error(t("Request failed"))
            return {
              vectorBucketName: Name,
              vectorBucketArn: VectorBucketArn,
              creationTime: Date.parse(CreationDate) / 1000,
            }
          })
          return { items, nextToken: page.nextPageToken && "admin:" + page.nextPageToken }
        }
        const data = await client.call(
          "ListVectorBuckets",
          { prefix: prefix || undefined, maxResults: 100, nextToken: nextToken?.slice("native:".length) },
          signal,
        )
        return { items: data.vectorBuckets, nextToken: data.nextToken && "native:" + data.nextToken }
      },
      [client, prefix, listBucketSummaries, t],
    ),
    listable,
  )
  if (serviceUnavailable(buckets.error))
    return (
      <>
        <PageHeader>
          <h1>{t("S3 Vectors")}</h1>
        </PageHeader>
        <Failure error={buckets.error} retry={buckets.reload} />
      </>
    )
  const bucket = selected || buckets.items[0]?.vectorBucketName || ""
  const summary = buckets.items.find((b) => b.vectorBucketName === bucket)
  const arn = summary?.vectorBucketArn || bucketArn(client.region, bucket)
  const create = canCreateBucket(client.region) && (
    <Button onClick={() => setDialog("bucket")}>
      <RiAddLine aria-hidden />
      {t("Create vector bucket")}
    </Button>
  )
  const tabs = {
    indexes: t("Indexes"),
    ...(can("GetVectorBucketPolicy", arn) ? { policy: t("Bucket policy") } : {}),
    ...(can("ListTagsForResource", arn) ? { tags: t("Tags") } : {}),
    ...(can("GetVectorBucket", arn) || can("DeleteVectorBucket", arn) ? { properties: t("Properties") } : {}),
  }
  const empty = listable && !prefix && !bucket && !buckets.error && !buckets.loading
  return (
    <>
      <PageHeader
        description={t("Manage vector buckets, indexes and similarity searches.")}
        actions={
          <>
            {listable && <Refresh disabled={buckets.loading} onClick={buckets.reset} />}
            <Button
              variant="outline"
              onClick={() => {
                setBucketName(bucket)
                setIndexName("")
                setDialog("open")
              }}
            >
              {t("Open by name")}
            </Button>
            {create}
          </>
        }
      >
        <h1>{t("S3 Vectors")}</h1>
      </PageHeader>
      {empty ? (
        <EmptyState
          title={t("No vector buckets")}
          description={create ? t("Create a vector bucket to store your first index.") : undefined}
          icon={<RiArchiveLine />}
        />
      ) : (
        <CatalogLayout>
          <CatalogBucketPane
            title={t("Vector buckets")}
            icon={RiArchiveLine}
            search={prefix}
            placeholder={t("Search vector buckets by prefix")}
            searchLabel={listable ? t("Search vector buckets by prefix") : undefined}
            onSearch={setPrefix}
            selected={bucket}
            names={buckets.items.map((b) => b.vectorBucketName)}
            onSelect={(name) => router.push(vectorHref(name))}
            emptyContent={buckets.loading || buckets.error ? null : !listable ? t("Open a bucket by name.") : undefined}
          >
            <More page={buckets} />
          </CatalogBucketPane>
          <section className="min-w-0 space-y-4 p-4 sm:p-5">
            {bucket ? (
              <>
                <div className="min-w-0">
                  <h2 className="break-all text-base font-semibold">{bucket}</h2>
                  <Identifier value={arn} />
                </div>
                <Tabs
                  key={bucket}
                  value={Object.hasOwn(tabs, tab) ? tab : "indexes"}
                  onValueChange={(v) => router.replace(vectorHref(bucket, undefined, v), { scroll: false })}
                  className="gap-4"
                >
                  <div className="border-b">
                    <SectionTabs tabs={tabs} />
                  </div>
                  <TabsContent value="indexes">
                    <Indexes client={client} bucket={bucket} arn={arn} />
                  </TabsContent>
                  <TabsContent value="policy">
                    <BucketPolicy client={client} bucket={bucket} arn={arn} />
                  </TabsContent>
                  <TabsContent value="tags">
                    <ResourceTags client={client} arn={arn} />
                  </TabsContent>
                  <TabsContent value="properties">
                    <BucketSettings
                      client={client}
                      bucket={bucket}
                      arn={arn}
                      deleted={() => {
                        buckets.reset()
                        router.replace(vectorHref())
                      }}
                    />
                  </TabsContent>
                </Tabs>
              </>
            ) : buckets.loading ? (
              <Spinner />
            ) : buckets.error ? null : (
              <EmptyState icon={<RiArchiveLine />} title={t("Select a vector bucket")} />
            )}
          </section>
        </CatalogLayout>
      )}
      {dialog === "bucket" && (
        <CreateDialog
          client={client}
          close={() => setDialog(undefined)}
          created={(name) => {
            setDialog(undefined)
            setPrefix("")
            buckets.reset()
            router.push(vectorHref(name))
          }}
        />
      )}
      {dialog === "open" && (
        <FormDialog
          title={t("Open by name")}
          description={t("Enter a bucket name and optionally an index name.")}
          submit={t("Open")}
          close={() => setDialog(undefined)}
          onSubmit={async () => {
            const name = checkName(bucketName.trim(), "bucket")
            const index = indexName.trim() && checkName(indexName.trim(), "index")
            setDialog(undefined)
            router.push(vectorHref(name, index))
          }}
        >
          <label className="grid gap-2 text-sm">
            {t("Vector bucket name")}
            <Input value={bucketName} onChange={(e) => setBucketName(e.target.value)} required />
          </label>
          <label className="grid gap-2 text-sm">
            {t("Index name")}
            <Input value={indexName} onChange={(e) => setIndexName(e.target.value)} />
          </label>
        </FormDialog>
      )}
    </>
  )
}

function Indexes({ client, bucket, arn }: { client: VectorClient; bucket: string; arn: string }) {
  const { t, i18n } = useTranslation()
  const { can, canCreateIndex, index: indexAccess } = useAccess()
  const router = useRouter()
  const [prefix, setPrefix] = useState("")
  const [creating, setCreating] = useState(false)
  const listable = can("ListIndexes", arn)
  const creatable = canCreateIndex(arn)
  const page = usePages(
    useCallback(
      async (nextToken: string | undefined, signal: AbortSignal) => {
        const r = await client.call(
          "ListIndexes",
          { vectorBucketName: bucket, prefix: prefix || undefined, maxResults: 100, nextToken },
          signal,
        )
        return { items: r.indexes, nextToken: r.nextToken }
      },
      [bucket, client, prefix],
    ),
    listable,
  )
  const columns: ColumnDef<IndexSummary>[] = [
    {
      accessorKey: "indexName",
      header: t("Index name"),
      cell: ({ row: { original: r } }) => {
        if (!indexAccess(r.indexArn).open) return <span className="font-mono text-xs">{r.indexName}</span>
        return (
          <Link
            className="inline-flex items-center gap-2 font-mono text-xs text-link hover:underline"
            href={vectorHref(bucket, r.indexName)}
          >
            <RiBubbleChartLine className="size-4" aria-hidden />
            {r.indexName}
          </Link>
        )
      },
    },
    {
      accessorKey: "creationTime",
      header: t("Created"),
      cell: ({ row }) => new Date(row.original.creationTime * 1000).toLocaleString(i18n.resolvedLanguage),
    },
    {
      id: "actions",
      header: t("Actions"),
      meta: { align: "end" },
      cell: ({ row: { original: r } }) => {
        const { query, settings } = indexAccess(r.indexArn)
        return (
          <div className="flex justify-end gap-1">
            {query && (
              <Button variant="ghost" size="sm" onClick={() => router.push(vectorHref(bucket, r.indexName, "query"))}>
                <RiSearchLine aria-hidden />
                {t("Query")}
              </Button>
            )}
            {settings && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => router.push(vectorHref(bucket, r.indexName, "settings"))}
              >
                {t("Settings")}
              </Button>
            )}
          </div>
        )
      },
    },
  ]
  const { table } = useDataTable({ columns, data: page.items, getRowId: (r) => r.indexName, disablePagination: true })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {listable && (
          <>
            <SearchInput
              value={prefix}
              onChange={setPrefix}
              placeholder={t("Search indexes by prefix")}
              className="min-w-40 flex-1 sm:max-w-xs"
              clearable
            />
            <Refresh onClick={page.reset} disabled={page.loading} />
          </>
        )}
        {creatable && (
          <Button className="ms-auto" onClick={() => setCreating(true)}>
            <RiAddLine aria-hidden />
            {t("Create index")}
          </Button>
        )}
      </div>
      {!listable ? (
        <EmptyState title={t("Open an index by name.")} />
      ) : page.items.length ? (
        <ResourceTable table={table} caption={t("Indexes")} />
      ) : !page.loading && !page.error ? (
        <EmptyState
          icon={<RiBubbleChartLine />}
          title={prefix ? t("No matching indexes") : t("No indexes")}
          description={prefix || !creatable ? undefined : t("Create an index to write and query vectors.")}
        />
      ) : null}
      <More page={page} />
      {creating && (
        <CreateDialog
          client={client}
          bucket={bucket}
          close={() => setCreating(false)}
          created={(name) => {
            setCreating(false)
            if (indexAccess(indexArn(arn, name)).open) router.push(vectorHref(bucket, name))
            else {
              setPrefix("")
              page.reset()
            }
          }}
        />
      )}
    </div>
  )
}
