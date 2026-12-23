"use client"

import { Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiArchiveLine, RiRefreshLine, RiCpuLine } from "@remixicon/react"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { CatalogBucketPane, CatalogLayout } from "@/components/table-catalog/bucket-pane"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useIsMobile } from "@/hooks/use-mobile"
import { useAdmin, useApi } from "@/contexts/api-context"
import { useS3 } from "@/contexts/s3-context"
import { usePermissions } from "@/hooks/use-permissions"
import { useResource } from "@/hooks/use-resource"
import { createKvClient } from "@/lib/kv-cache/client"
import type { DiagnosisResult } from "@/lib/kv-cache/diagnosis"
import { bindKvClient, kvErrorCode, kvHref, kvTabs, validCacheBucket } from "@/lib/kv-cache/workspace"
import { useKvDirectory } from "@/components/kv-cache/directory"
import { OpenDialog } from "@/components/kv-cache/open-dialog"
import { Workspace } from "@/components/kv-cache/workspace"

export default function KvCachePage() {
  return (
    <Page>
      <Suspense fallback={<Spinner />}>
        <Catalog />
      </Suspense>
    </Page>
  )
}

function Catalog() {
  const { t } = useTranslation()
  const router = useRouter()
  const params = useSearchParams()
  const s3 = useS3()
  const api = useApi()
  const admin = useAdmin()
  const client = useMemo(() => createKvClient(s3, api), [s3, api])
  const { names, record } = useKvDirectory()
  const { mayCapability, hasFetchedPolicy, hasPendingChecks, permissionServiceStatus, retryPermissions } =
    usePermissions()
  const mobile = useIsMobile()
  const bucket = params.get("bucket") ?? ""
  const tab = kvTabs.find((item) => item === params.get("tab")) ?? "overview"
  const activeTab = useRef(tab)
  const sampleInvalidated = useRef<string | null>(null)
  const [prefix, setPrefix] = useState("")
  const [dialog, setDialog] = useState<"open" | "create" | null>(null)
  const [reports, setReports] = useState(new Map<string, DiagnosisResult>())
  const valid = validCacheBucket(bucket)
  const allowed = valid && hasFetchedPolicy && mayCapability("objects.view", { bucket })
  const pending = valid && !allowed && (!hasFetchedPolicy || hasPendingChecks())
  const remember = useCallback(
    (name: string, report: DiagnosisResult | null) => {
      setReports((previous) => {
        if (!report && !previous.has(name)) return previous
        const next = new Map(previous)
        if (report) next.set(name, report)
        else next.delete(name)
        return next
      })
    },
    [setReports],
  )
  const check = useCallback(
    async (signal: AbortSignal) => {
      try {
        const overview = await admin.getKvOverview(client, bucket, activeTab.current === "overview", signal)
        signal.throwIfAborted()
        sampleInvalidated.current = null
        record(bucket, true)
        return { ...overview, updated: Date.now() }
      } catch (error) {
        if (!signal.aborted) {
          // A denial or a transient failure does not prove the name is a regular bucket.
          if (kvErrorCode(error) === "NoSuchBucket") record(bucket, false)
          remember(bucket, null)
        }
        throw error
      }
    },
    [admin, client, bucket, record, remember],
  )
  const binding = useResource(allowed ? check : null)
  const bindingEtag = binding.data?.bindingEtag
  const boundClient = useMemo(
    () => bindKvClient(client, bucket, bindingEtag, admin),
    [client, bucket, bindingEtag, admin],
  )
  const sampleMissing = tab === "overview" && !!bindingEtag && !binding.data?.sample
  const reload = binding.reload
  // Do not request a sample on unrelated tabs. A direct link or a deletion needs one on return.
  useLayoutEffect(() => {
    activeTab.current = tab
    if (sampleMissing || (tab === "overview" && bindingEtag && sampleInvalidated.current === bucket)) {
      sampleInvalidated.current = null
      reload()
    }
  }, [bindingEtag, bucket, reload, sampleMissing, tab])
  const select = (name: string) => {
    if (dialog === "create") remember(name, null)
    setDialog(null)
    setPrefix("")
    if (name === bucket) binding.reload()
    if (name !== bucket || tab !== "overview") router.push(kvHref(name))
  }
  const refresh = () => {
    if (!allowed || permissionServiceStatus === "unavailable") retryPermissions()
    binding.reload()
  }
  const visible = [...names].filter((name) => name.includes(prefix.trim())).sort()
  const code = kvErrorCode(binding.error)
  return (
    <>
      <PageHeader
        description={t("kvCache.description")}
        actions={
          <>
            {bucket && (
              <Button
                variant="outline"
                size="icon"
                aria-label={t("Refresh")}
                title={t("Refresh")}
                disabled={binding.loading}
                onClick={refresh}
              >
                <RiRefreshLine aria-hidden />
              </Button>
            )}
            <Button variant="outline" onClick={() => setDialog("open")}>
              {t("Open by name")}
            </Button>
            {mayCapability("bucket.create") && (
              <Button onClick={() => setDialog("create")}>
                <RiAddLine aria-hidden />
                {t("kvCache.create")}
              </Button>
            )}
          </>
        }
      >
        <h1>{t("KV cache buckets")}</h1>
      </PageHeader>
      <CatalogLayout>
        {mobile ? (
          <div className="min-w-0 space-y-2 border-b p-4 text-xs">
            {names.size > 0 && (
              <label className="grid min-w-0 gap-2">
                {t("kvCache.confirmed", { count: names.size })}
                <NativeSelect
                  className="w-full max-w-full"
                  value={names.has(bucket) ? bucket : ""}
                  onChange={(event) => select(event.target.value)}
                >
                  {!names.has(bucket) && (
                    <NativeSelectOption disabled value="">
                      {t("KV cache buckets")}
                    </NativeSelectOption>
                  )}
                  {[...names].sort().map((name) => (
                    <NativeSelectOption key={name} value={name}>
                      {name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            )}
            <p className="leading-relaxed text-muted-foreground">{t("kvCache.sessionHint")}</p>
          </div>
        ) : (
          <CatalogBucketPane
            title={t("kvCache.confirmed", { count: names.size })}
            search={prefix}
            searchLabel={t("Search buckets")}
            onSearch={setPrefix}
            names={visible}
            selected={bucket}
            icon={RiArchiveLine}
            onSelect={select}
            emptyContent={!names.size ? t("kvCache.sessionHint") : undefined}
          >
            {names.size > 0 && (
              <p className="p-4 text-xs leading-relaxed text-muted-foreground">{t("kvCache.sessionHint")}</p>
            )}
          </CatalogBucketPane>
        )}
        <section className="min-w-0 p-4 sm:p-5">
          {!bucket ? (
            <div className="mx-auto flex min-h-72 max-w-md flex-col items-center justify-center gap-4 text-center lg:min-h-[28rem]">
              <RiCpuLine className="size-9 text-primary" aria-hidden />
              <h2 className="text-lg font-semibold">{t("kvCache.start")}</h2>
              <p className="text-sm leading-relaxed text-muted-foreground">{t("kvCache.directHint")}</p>
              <Button variant="outline" onClick={() => setDialog("open")}>
                {t("Open by name")}
              </Button>
            </div>
          ) : binding.loading || pending || sampleMissing ? (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              {t("kvCache.checking")}
            </div>
          ) : binding.data ? (
            <Workspace
              key={JSON.stringify([bucket, bindingEtag])}
              bucket={bucket}
              bindingEtag={bindingEtag}
              client={boundClient}
              placement={binding.data.placement}
              sample={binding.data.sample}
              reload={reload}
              onEntriesDeleted={() => {
                sampleInvalidated.current = bucket
              }}
              updated={binding.data.updated}
              tab={tab}
              result={reports.get(bucket) ?? null}
              onResult={(report) => remember(bucket, report)}
              onRemoved={() => {
                record(bucket, false)
                remember(bucket, null)
                router.replace(kvHref(""))
              }}
            />
          ) : (
            <div className="space-y-4" role="alert">
              <h2 className="text-xl font-semibold break-all">{bucket}</h2>
              <h3 className="font-semibold">{t("kvCache.unknown")}</h3>
              <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">
                {!validCacheBucket(bucket)
                  ? t("kvCache.invalid")
                  : !allowed || ["AccessDenied", "PERMISSION_DENIED", "403"].includes(code)
                    ? t("kvCache.noRead")
                    : t("kvCache.unverified", { code })}
              </p>
              {validCacheBucket(bucket) && (
                <Button variant="outline" onClick={refresh}>
                  <RiRefreshLine aria-hidden />
                  {t("Retry")}
                </Button>
              )}
            </div>
          )}
        </section>
      </CatalogLayout>
      {dialog && (
        <OpenDialog create={dialog === "create"} client={client} close={() => setDialog(null)} select={select} />
      )}
    </>
  )
}
