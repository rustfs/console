"use client"

import { useCallback, useMemo, useState } from "react"
import { usePermissions } from "@/hooks/use-permissions"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiBubbleChartLine, RiSearchLine } from "@remixicon/react"
import { ResourceScopedHeader } from "@/components/buckets/scoped-header"
import { PageHeader } from "@/components/page-header"
import { SearchInput } from "@/components/search-input"
import { EmptyState } from "@/components/empty-state"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import type { IndexInfo, Vector, VectorClient } from "@/lib/vectors/client"
import type { IndexAccess } from "@/lib/vectors/access"
import {
  accessDenied,
  bucketArn,
  indexArn,
  indexScope,
  listVectorPage,
  vectorHref,
  type QueryTarget,
} from "@/lib/vectors/model"
import { Failure, More, Refresh, SectionTabs, useAccess, usePages, useResource } from "./shared"
import { VectorRows } from "./vector-rows"
import { WriteDialog } from "./write-dialog"
import { VectorQuery } from "./query"
import { IndexSettings } from "./settings"

type IndexProps = { client: VectorClient; bucket: string; name: string; tab: string }

export function VectorIndex({ client, bucket, name, tab }: IndexProps) {
  const router = useRouter()
  const { can, index } = useAccess()
  const target = useMemo(
    () => ({
      vectorBucketName: bucket,
      indexName: name,
      indexArn: indexArn(bucketArn(client.region, bucket), name),
    }),
    [bucket, name, client],
  )
  const load = useCallback(
    async (signal: AbortSignal) => (await client.call("GetIndex", indexScope(target), signal)).index,
    [client, target],
  )
  const info = useResource(can("GetIndex", target.indexArn) ? load : null)
  if (info.loading) return <Spinner />
  const denied = accessDenied(info.error)
  const access = index(target.indexArn, tab, denied)
  if (info.error && (!denied || !access.open))
    return (
      <>
        <PageHeader
          actions={
            <Button variant="outline" onClick={() => router.push(vectorHref(bucket))}>
              {bucket}
            </Button>
          }
        >
          <h1>{name}</h1>
        </PageHeader>
        <Failure error={info.error} retry={info.reload} />
      </>
    )
  return (
    <IndexPanel
      access={access}
      client={client}
      target={info.data ?? target}
      info={info.data}
      tab={tab}
      reload={info.reload}
    />
  )
}

function IndexPanel({
  access,
  client,
  target,
  tab,
  info,
  reload,
}: {
  access: IndexAccess
  client: VectorClient
  target: QueryTarget
  tab: string
  info?: IndexInfo
  reload: () => void
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const { vectorBucketName: bucket, indexName: name } = target
  const { list, write, data, query, settings } = access
  const { canAccessPath } = usePermissions()
  const back = vectorHref(bucket)
  const [keysOnly, setKeysOnly] = useState(false)
  const read = access.read && !keysOnly
  const [draft, setDraft] = useState<Vector | "new">()
  const [source, setSource] = useState<{ key: string; id: number }>()
  const [search, setSearch] = useState("")
  const [lookup, setLookup] = useState("")
  const [version, setVersion] = useState(0)
  const tabs = {
    ...(data ? { data: t("Vector data") } : {}),
    ...(query ? { query: t("Query") } : {}),
    ...(settings ? { settings: t("Index settings") } : {}),
  }
  const current = Object.hasOwn(tabs, tab) ? tab : Object.keys(tabs)[0]
  const [visited, setVisited] = useState(current === "data")
  const [queried, setQueried] = useState(current === "query")
  const go = (value: string) => {
    if (value === "data") setVisited(true)
    if (value === "query") setQueried(true)
    router.replace(vectorHref(bucket, name, value), { scroll: false })
  }
  const page = usePages(
    useCallback(
      async (nextToken: string | undefined, signal: AbortSignal) => {
        if (lookup) {
          const r = await client.call(
            "GetVectors",
            { ...indexScope(target), keys: [lookup], returnMetadata: true },
            signal,
          )
          return { items: r.vectors }
        }
        const result = await listVectorPage(client, target, nextToken, access.read, signal)
        if (result.keysOnly && !signal.aborted) setKeysOnly(true)
        return result
      },
      [client, target, lookup, access.read],
    ),
    (visited || current === "data" || (current === "query" && access.read)) && (lookup ? read : list),
  )
  const actions = {
    access: { ...access, read },
    client,
    index: target,
    edit: write ? (row: Vector) => setDraft(row) : undefined,
    similar: (key: string) => {
      setSource((prev) => ({ key, id: (prev?.id ?? 0) + 1 }))
      go("query")
    },
  }
  const refreshVectors = () => {
    setSource(undefined)
    setQueried(false)
    page.reset()
  }
  const refresh = () => {
    setKeysOnly(false)
    reload()
    if (!info) {
      page.reset()
      setVersion((v) => v + 1)
    }
  }
  const header = (
    <ResourceScopedHeader
      name={name}
      backLabel={t("Indexes")}
      description={
        <span className="break-all">
          {[bucket, info && `${info.dimension} × float32`, info?.distanceMetric].filter(Boolean).join(" · ")}
        </span>
      }
      href={canAccessPath(back) ? back : undefined}
      actions={
        <>
          <Refresh onClick={refresh} />
          {write && (
            <Button onClick={() => setDraft("new")}>
              <RiAddLine aria-hidden />
              {t("Write vectors")}
            </Button>
          )}
        </>
      }
    >
      {current && (
        <div className="border-b">
          <SectionTabs tabs={tabs} />
        </div>
      )}
    </ResourceScopedHeader>
  )
  if (!current)
    return (
      <>
        {header}
        <EmptyState title={t("Access denied")} />
      </>
    )
  return (
    <Tabs value={current} onValueChange={go} className="min-w-0 gap-5">
      {header}
      <TabsContent value="data" className="min-w-0 space-y-4">
        {read && (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (lookup === search) page.reset()
              setLookup(search)
            }}
          >
            <SearchInput
              className="min-w-40 flex-1 sm:max-w-sm"
              value={search}
              onChange={(value) => {
                setSearch(value)
                if (!value) setLookup("")
              }}
              clearable
              placeholder={t("Find by exact key")}
            />
            <Button type="submit" variant="outline" disabled={!search}>
              <RiSearchLine aria-hidden />
              {t("Find")}
            </Button>
          </form>
        )}
        {page.items.length ? (
          <>
            <p role="status" className="text-sm text-muted-foreground">
              {t("Loaded {count} vectors", { count: page.items.length })}
            </p>
            <VectorRows {...actions} items={page.items} deleted={refreshVectors} />
          </>
        ) : !page.loading && !page.error ? (
          <EmptyState
            icon={<RiBubbleChartLine />}
            title={
              lookup
                ? t("Vector key not found.")
                : list
                  ? t("No vectors")
                  : read
                    ? t("Open a record by key.")
                    : t("Write vectors")
            }
            description={!lookup && write ? t("Write a vector or fill a batch with examples.") : undefined}
          />
        ) : null}
        <More page={page} />
      </TabsContent>
      <TabsContent value="query" keepMounted className="min-w-0">
        {query && (queried || current === "query") && (
          <VectorQuery
            {...actions}
            key={`${version}-${source?.id}-${read}`}
            source={source?.key}
            keys={page.items.map((r) => r.key)}
          />
        )}
      </TabsContent>
      <TabsContent value="settings" className="min-w-0">
        {settings && (
          <IndexSettings key={version} access={access} index={target} info={info} client={client} reload={reload} />
        )}
      </TabsContent>
      {draft && write && (
        <WriteDialog
          canRead={read}
          client={client}
          index={target}
          row={draft === "new" ? undefined : draft}
          close={() => setDraft(undefined)}
          saved={() => {
            setDraft(undefined)
            setSearch("")
            setLookup("")
            refreshVectors()
            go("data")
          }}
        />
      )}
    </Tabs>
  )
}
