"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiArrowRightSLine, RiBox3Line, RiRefreshLine } from "@remixicon/react"
import { PageHeader } from "@/components/page-header"
import { SearchInput } from "@/components/search-input"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useBucket } from "@/hooks/use-bucket"
import { usePermissions, useActionChecks } from "@/hooks/use-permissions"
import { getBucketNameError } from "@/lib/bucket-name"
import { buildModuleBucketPath } from "@/lib/module-bucket-route"

type ModuleRoute = "/on-demand-migration" | "/replication"

const pageSize = 40

export function BucketModulePicker({ route, title }: { route: ModuleRoute; title: string }) {
  const { t } = useTranslation()
  const router = useRouter()
  const { listBuckets } = useBucket()
  const { canAction, checkAction, hasPendingChecks, permissionServiceStatus, retryPermissions } = usePermissions()
  const migration = route === "/on-demand-migration"
  const canView = !migration || canAction("admin:GetBucketOnDemandMigration")
  const canList = canView && canAction("s3:ListAllMyBuckets")
  const [query, setQuery] = React.useState("")
  const [page, setPage] = React.useState(0)
  const [revision, setRevision] = React.useState(0)
  const [result, setResult] = React.useState<{ names: string[] | null; source: typeof listBuckets; revision: number }>()
  const [directError, setDirectError] = React.useState("")
  const [opening, setOpening] = React.useState(false)
  const names = canList && result?.source === listBuckets && result.revision === revision ? result.names : undefined
  const loading = canList && names === undefined

  React.useEffect(() => {
    if (!canList) return
    let current = true
    void listBuckets({ force: revision > 0 }).then(
      ({ Buckets }) => {
        const names = (Buckets ?? []).flatMap(({ Name }) => (Name ? [Name] : [])).sort()
        if (current) setResult({ names, source: listBuckets, revision })
      },
      () => {
        if (current) setResult({ names: null, source: listBuckets, revision })
      },
    )
    return () => {
      current = false
    }
  }, [canList, listBuckets, revision])

  const matches = React.useMemo(
    () => (names ?? []).filter((name) => name.toLowerCase().includes(query.trim().toLowerCase())),
    [names, query],
  )
  // Only pin checks for the visible page. Listing a bucket never grants permission to read its rules.
  const candidates = matches.slice(page * pageSize, (page + 1) * pageSize)
  useActionChecks(
    migration ? [] : candidates.map((bucket) => ({ action: "s3:GetReplicationConfiguration", context: { bucket } })),
  )
  const allowed = migration
    ? candidates
    : candidates.filter((bucket) => canAction("s3:GetReplicationConfiguration", { bucket }))
  const unresolved = permissionServiceStatus === "pending" || hasPendingChecks()
  const openKnownBucket = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (opening) return
    const bucket = String(new FormData(event.currentTarget).get("bucket") ?? "").trim()
    const error = getBucketNameError(bucket)
    if (error) {
      setDirectError(t(error))
      return
    }
    setOpening(true)
    setDirectError("")
    try {
      const authorized = migration
        ? await checkAction("admin:GetBucketOnDemandMigration")
        : await checkAction("s3:GetReplicationConfiguration", { bucket })
      if (!authorized) {
        setDirectError(t("Could not confirm access to this bucket. Check the name and your permissions."))
        return
      }
      router.push(buildModuleBucketPath(route, bucket))
    } catch {
      setDirectError(t("Could not confirm access to this bucket. Check the name and your permissions."))
    } finally {
      setOpening(false)
    }
  }

  return (
    <>
      <PageHeader
        actions={
          <Button
            variant="outline"
            disabled={loading}
            onClick={() => {
              retryPermissions()
              setPage(0)
              setRevision((value) => value + 1)
            }}
          >
            {loading ? <Spinner aria-hidden /> : <RiRefreshLine className="size-4" aria-hidden />}
            {t("Refresh")}
          </Button>
        }
      >
        <h1>{title}</h1>
      </PageHeader>
      {permissionServiceStatus === "unavailable" ? (
        <p role="alert" className="text-sm text-destructive">
          {t("Unable to verify permissions. Refresh and try again.")}
        </p>
      ) : null}
      {!canView && permissionServiceStatus !== "unavailable" ? (
        <p role="status" className="text-sm text-muted-foreground">
          {unresolved ? t("Loading") : t("On-demand migration is unavailable")}
        </p>
      ) : null}
      {canList && names !== null ? (
        <section className="min-w-0 divide-y border bg-card" aria-labelledby="choose-bucket">
          <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <h2 id="choose-bucket" className="font-medium">
              {t("Select a bucket")}
            </h2>
            <SearchInput
              value={query}
              onChange={(value) => {
                setQuery(value)
                setPage(0)
              }}
              placeholder={t("Search buckets…")}
              className="sm:max-w-xs"
              clearable
            />
          </div>
          {allowed.map((bucket) => (
            <Link
              key={bucket}
              href={buildModuleBucketPath(route, bucket)}
              className="flex min-h-12 items-center gap-3 px-5 py-3 text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <RiBox3Line className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 break-all">{bucket}</span>
              <RiArrowRightSLine className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
            </Link>
          ))}
          {!allowed.length ? (
            <p role="status" className="p-6 text-center text-sm text-muted-foreground">
              {loading || unresolved
                ? t("Loading")
                : query && !matches.length
                  ? t("No buckets match your search")
                  : t("No selectable buckets on this page.")}
            </p>
          ) : null}
          {matches.length > pageSize ? (
            <div className="flex items-center justify-end gap-3 p-3 text-sm">
              <Button variant="outline" onClick={() => setPage(page - 1)} disabled={!page}>
                {t("Previous")}
              </Button>
              {page + 1} / {Math.ceil(matches.length / pageSize)}
              <Button
                variant="outline"
                onClick={() => setPage(page + 1)}
                disabled={(page + 1) * pageSize >= matches.length}
              >
                {t("Next")}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
      {names === null ? (
        <p role="alert" className="text-sm text-destructive">
          {t("Bucket suggestions could not be loaded. Enter a bucket name or retry.")}
        </p>
      ) : null}
      {canView && (!canList || names === null || (!allowed.length && !loading && !unresolved)) ? (
        <form className="space-y-3 border bg-card p-5" onSubmit={openKnownBucket}>
          <label htmlFor="known-bucket" className="font-medium">
            {t("Open a known bucket")}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="known-bucket"
              name="bucket"
              className="sm:max-w-md"
              placeholder={t("Bucket Name")}
              required
              maxLength={63}
              autoComplete="off"
              spellCheck={false}
              disabled={opening}
              aria-invalid={Boolean(directError)}
              aria-describedby={directError ? "bucket-open-error" : undefined}
              onChange={() => setDirectError("")}
            />
            <Button type="submit" disabled={opening}>
              {opening ? <Spinner aria-hidden /> : null}
              {t("Open")}
            </Button>
          </div>
          {directError ? (
            <p id="bucket-open-error" role="alert" className="text-sm text-destructive">
              {directError}
            </p>
          ) : null}
        </form>
      ) : null}
    </>
  )
}
