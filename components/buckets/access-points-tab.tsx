"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import {
  RiAddLine,
  RiCloseLine,
  RiDeleteBin5Line,
  RiEdit2Line,
  RiFolderOpenLine,
  RiPriceTag3Line,
  RiRefreshLine,
  RiShieldKeyholeLine,
} from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { CopyButton } from "@/components/copy-button"
import { SearchInput } from "@/components/search-input"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { DANGER_BUTTON_CLASS } from "@/components/danger-button"
import { useMessage } from "@/lib/feedback/message"
import { useS3ExpressActions, useS3ExpressCapabilities } from "@/hooks/use-s3-express"
import {
  buildAccessPointAlias,
  DEFAULT_RUSTFS_ACCOUNT_ID,
  isValidAccessPointAlias,
  isValidDirectoryBucketName,
  parseAccessPointAlias,
  parseDirectoryBucketName,
  type MergedBucketRecord,
} from "@/lib/s3-express"
import {
  ACCESS_POINT_SCOPE_PERMISSIONS,
  type AccessPointScopePermission,
  type S3ControlAccessPointScope,
  type S3ControlAccessPointSummary,
  type S3ControlTag,
} from "@/lib/s3-control"
import { cn } from "@/lib/utils"

interface BucketAccessPointsTabProps {
  bucketName?: string
  zoneId?: string
  bucketArn?: string
  directoryBuckets?: MergedBucketRecord[]
  onSelectBucket?: (bucketName: string) => void
  onBrowseAlias?: (alias: string, bucketName: string) => void
}

function buildStarterAccessPointPolicy(ap: S3ControlAccessPointSummary): string {
  return JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "*" },
          Action: ["s3express:CreateSession"],
          Resource: ap.accessPointArn || `arn:aws:s3express:*:*:accesspoint/${ap.name}`,
        },
      ],
    },
    null,
    2,
  )
}

function parsePrefixesInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  )
}

export function BucketAccessPointsTab({
  bucketName,
  zoneId,
  bucketArn,
  directoryBuckets = [],
  onSelectBucket,
  onBrowseAlias,
}: BucketAccessPointsTabProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const expressActions = useS3ExpressActions()
  const { capabilities } = useS3ExpressCapabilities()
  const isGlobalView = !bucketName

  const [accessPoints, setAccessPoints] = React.useState<S3ControlAccessPointSummary[]>([])
  const [search, setSearch] = React.useState("")
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [mutating, setMutating] = React.useState(false)

  // Create Access Point state
  const [createOpen, setCreateOpen] = React.useState(false)
  const [targetBucketInput, setTargetBucketInput] = React.useState(bucketName ?? "")
  const [apBaseName, setApBaseName] = React.useState("")
  const [createPrefixes, setCreatePrefixes] = React.useState("")
  const [createPermissions, setCreatePermissions] = React.useState<AccessPointScopePermission[]>([
    "GetObject",
    "ListBucket",
  ])
  const [createError, setCreateError] = React.useState("")

  // Policy Editor state
  const [policyTarget, setPolicyTarget] = React.useState<S3ControlAccessPointSummary | null>(null)
  const [policyJson, setPolicyJson] = React.useState("{}")
  const [policyLoading, setPolicyLoading] = React.useState(false)
  const [policyError, setPolicyError] = React.useState("")

  // Scope Editor state
  const [scopeTarget, setScopeTarget] = React.useState<S3ControlAccessPointSummary | null>(null)
  const [scopePrefixes, setScopePrefixes] = React.useState("")
  const [scopePermissions, setScopePermissions] = React.useState<AccessPointScopePermission[]>([])
  const [scopeLoading, setScopeLoading] = React.useState(false)
  const [scopeError, setScopeError] = React.useState("")

  // Tags Editor state
  const [tagsTarget, setTagsTarget] = React.useState<S3ControlAccessPointSummary | null>(null)
  const [apTags, setApTags] = React.useState<S3ControlTag[]>([])
  const [tagsLoading, setTagsLoading] = React.useState(false)
  const [tagsError, setTagsError] = React.useState("")
  const [newTagKey, setNewTagKey] = React.useState("")
  const [newTagValue, setNewTagValue] = React.useState("")

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = React.useState<S3ControlAccessPointSummary | null>(null)

  const requestIdRef = React.useRef(0)

  const effectiveCreateBucket = (bucketName || targetBucketInput).trim()
  const resolvedZoneId =
    zoneId ||
    parseDirectoryBucketName(effectiveCreateBucket)?.zoneId ||
    directoryBuckets.find((b) => b.Name === effectiveCreateBucket)?.zoneId ||
    ""

  const loadAccessPoints = React.useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setLoadError("")
    try {
      const items: S3ControlAccessPointSummary[] = []
      let nextToken: string | undefined
      const seen = new Set<string>()
      for (;;) {
        const res = await expressActions.listAccessPoints(bucketName || undefined, nextToken, bucketArn)
        if (requestId !== requestIdRef.current) return
        items.push(...res.accessPoints)
        if (!res.nextToken || seen.has(res.nextToken)) break
        seen.add(res.nextToken)
        nextToken = res.nextToken
      }
      setAccessPoints(items.sort((a, b) => a.name.localeCompare(b.name)))
    } catch (error) {
      if (requestId !== requestIdRef.current) return
      setLoadError(
        error instanceof Error && error.message
          ? error.message
          : t("Unable to load access points. Refresh to try again."),
      )
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [bucketArn, bucketName, expressActions, t])

  React.useEffect(() => {
    void loadAccessPoints()
    return () => {
      requestIdRef.current += 1
    }
  }, [loadAccessPoints])

  const previewAlias = apBaseName.trim() && resolvedZoneId ? buildAccessPointAlias(apBaseName, resolvedZoneId) : ""
  const isAliasValid = Boolean(
    effectiveCreateBucket &&
    isValidDirectoryBucketName(effectiveCreateBucket) &&
    previewAlias &&
    isValidAccessPointAlias(previewAlias, resolvedZoneId),
  )

  const filteredAccessPoints = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return accessPoints
    return accessPoints.filter(
      (ap) =>
        ap.name.toLowerCase().includes(q) ||
        (ap.alias ?? "").toLowerCase().includes(q) ||
        ap.bucket.toLowerCase().includes(q),
    )
  }, [accessPoints, search])

  const resolveApArn = (ap: S3ControlAccessPointSummary): string => {
    if (ap.accessPointArn) return ap.accessPointArn
    const accountId = capabilities.accountId || DEFAULT_RUSTFS_ACCOUNT_ID
    const bucketRecord = directoryBuckets.find((b) => b.Name === ap.bucket)
    const region = bucketRecord?.BucketRegion || "us-east-1"
    return `arn:aws:s3express:${region}:${accountId}:accesspoint/${ap.name}`
  }

  const togglePermission = (
    list: AccessPointScopePermission[],
    setList: React.Dispatch<React.SetStateAction<AccessPointScopePermission[]>>,
    permission: AccessPointScopePermission,
  ) => {
    if (list.includes(permission)) {
      setList(list.filter((item) => item !== permission))
    } else {
      setList([...list, permission])
    }
  }

  const handleCreate = async () => {
    if (mutating) return
    if (!effectiveCreateBucket || !isValidDirectoryBucketName(effectiveCreateBucket)) {
      setCreateError(t("Select or enter a valid directory bucket (<base>--<az-id>--x-s3)"))
      return
    }
    if (!previewAlias || !isValidAccessPointAlias(previewAlias, resolvedZoneId)) {
      setCreateError(t("Access point name must form a valid <name>--<az-id>--xa-s3 alias"))
      return
    }
    setCreateError("")
    setMutating(true)
    try {
      const prefixes = parsePrefixesInput(createPrefixes)
      const scope: S3ControlAccessPointScope | undefined =
        prefixes.length > 0 || createPermissions.length > 0 ? { prefixes, permissions: createPermissions } : undefined
      const selectedRecord = directoryBuckets.find((b) => b.Name === effectiveCreateBucket)
      await expressActions.createAccessPoint({
        name: previewAlias,
        bucket: effectiveCreateBucket,
        bucketArn: bucketArn || selectedRecord?.bucketArn,
        scope,
      })
      message.success(t("Create Success"))
      setCreateOpen(false)
      setApBaseName("")
      setCreatePrefixes("")
      setCreatePermissions(["GetObject", "ListBucket"])
      await loadAccessPoints()
    } catch (error) {
      const msg = error instanceof Error ? error.message : t("Create Failed")
      setCreateError(msg)
      message.error(msg)
    } finally {
      setMutating(false)
    }
  }

  const openPolicyEditor = async (ap: S3ControlAccessPointSummary) => {
    setPolicyTarget(ap)
    setPolicyError("")
    setPolicyJson("{}")
    setPolicyLoading(true)
    try {
      const existing = await expressActions.getAccessPointPolicy(ap.name, {
        bucketName: ap.bucket || bucketName,
        arn: ap.accessPointArn || bucketArn,
      })
      if (existing) {
        try {
          setPolicyJson(JSON.stringify(JSON.parse(existing), null, 2))
        } catch {
          setPolicyJson(existing)
        }
      } else {
        setPolicyJson(buildStarterAccessPointPolicy(ap))
      }
    } catch (error) {
      const code = (error as { code?: string })?.code
      if (code === "NoSuchAccessPointPolicy" || code === "NoSuchConfiguration") {
        setPolicyJson(buildStarterAccessPointPolicy(ap))
      } else {
        setPolicyError(error instanceof Error ? error.message : t("Failed to load access point policy"))
      }
    } finally {
      setPolicyLoading(false)
    }
  }

  const handleSavePolicy = async () => {
    if (!policyTarget || mutating) return
    try {
      const parsed = JSON.parse(policyJson) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error()
      }
    } catch {
      setPolicyError(t("Policy format is invalid. Please check the JSON syntax."))
      return
    }
    setPolicyError("")
    setMutating(true)
    try {
      await expressActions.putAccessPointPolicy(policyTarget.name, policyJson, {
        bucketName: policyTarget.bucket || bucketName,
        arn: policyTarget.accessPointArn || bucketArn,
      })
      message.success(t("Save Policy"))
      setPolicyTarget(null)
    } catch (error) {
      const msg = error instanceof Error ? error.message : t("Edit Failed")
      setPolicyError(msg)
      message.error(msg)
    } finally {
      setMutating(false)
    }
  }

  const handleDeletePolicy = async () => {
    if (!policyTarget || mutating) return
    setMutating(true)
    try {
      await expressActions.deleteAccessPointPolicy(policyTarget.name, {
        bucketName: policyTarget.bucket || bucketName,
        arn: policyTarget.accessPointArn || bucketArn,
      })
      message.success(t("Delete Success"))
      setPolicyTarget(null)
    } catch (error) {
      const msg = error instanceof Error ? error.message : t("Delete Failed")
      setPolicyError(msg)
      message.error(msg)
    } finally {
      setMutating(false)
    }
  }

  const openScopeEditor = async (ap: S3ControlAccessPointSummary) => {
    setScopeTarget(ap)
    setScopeError("")
    setScopePrefixes("")
    setScopePermissions([])
    setScopeLoading(true)
    try {
      const current = await expressActions.getAccessPointScope(ap.name, {
        bucketName: ap.bucket || bucketName,
        arn: ap.accessPointArn || bucketArn,
      })
      setScopePrefixes(current.prefixes.join("\n"))
      setScopePermissions(current.permissions)
    } catch (error) {
      const code = (error as { code?: string })?.code
      if (code !== "NoSuchAccessPointScope" && code !== "NoSuchConfiguration") {
        setScopeError(error instanceof Error ? error.message : t("Failed to load access point scope"))
      }
    } finally {
      setScopeLoading(false)
    }
  }

  const handleSaveScope = async () => {
    if (!scopeTarget || mutating) return
    setScopeError("")
    setMutating(true)
    try {
      await expressActions.putAccessPointScope(
        scopeTarget.name,
        {
          prefixes: parsePrefixesInput(scopePrefixes),
          permissions: scopePermissions,
        },
        {
          bucketName: scopeTarget.bucket || bucketName,
          arn: scopeTarget.accessPointArn || bucketArn,
        },
      )
      message.success(t("Edit Success"))
      setScopeTarget(null)
    } catch (error) {
      const msg = error instanceof Error ? error.message : t("Edit Failed")
      setScopeError(msg)
      message.error(msg)
    } finally {
      setMutating(false)
    }
  }

  const openTagsEditor = async (ap: S3ControlAccessPointSummary) => {
    setTagsTarget(ap)
    setTagsError("")
    setNewTagKey("")
    setNewTagValue("")
    setApTags([])
    setTagsLoading(true)
    try {
      const items = await expressActions.listResourceTags(resolveApArn(ap))
      setApTags(items)
    } catch (error) {
      setTagsError(error instanceof Error ? error.message : t("Failed to load resource tags"))
    } finally {
      setTagsLoading(false)
    }
  }

  const handleAddApTag = async () => {
    if (!tagsTarget || mutating) return
    const key = newTagKey.trim()
    if (!key) {
      setTagsError(t("Tag key is required"))
      return
    }
    setTagsError("")
    setMutating(true)
    try {
      const arn = resolveApArn(tagsTarget)
      await expressActions.tagResource(arn, [{ key, value: newTagValue.trim() }])
      setNewTagKey("")
      setNewTagValue("")
      setApTags(await expressActions.listResourceTags(arn))
      message.success(t("Create Success"))
    } catch (error) {
      setTagsError(error instanceof Error ? error.message : t("Create Failed"))
    } finally {
      setMutating(false)
    }
  }

  const handleRemoveApTag = async (tagKey: string) => {
    if (!tagsTarget || mutating) return
    setTagsError("")
    setMutating(true)
    try {
      const arn = resolveApArn(tagsTarget)
      await expressActions.untagResource(arn, [tagKey])
      setApTags(await expressActions.listResourceTags(arn))
      message.success(t("Delete Success"))
    } catch (error) {
      setTagsError(error instanceof Error ? error.message : t("Delete Failed"))
    } finally {
      setMutating(false)
    }
  }

  const handleDeleteAccessPoint = async () => {
    if (!deleteTarget || mutating) return
    setMutating(true)
    try {
      await expressActions.deleteAccessPoint(deleteTarget.name, {
        bucketName: deleteTarget.bucket || bucketName,
        arn: deleteTarget.accessPointArn || bucketArn,
      })
      message.success(t("Delete Success"))
      setDeleteTarget(null)
      await loadAccessPoints()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("Delete Failed"))
    } finally {
      setMutating(false)
    }
  }

  return (
    <div className="space-y-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm text-muted-foreground">
            {isGlobalView
              ? t("Manage S3 Express directory access points across all directory buckets in this account.")
              : t(
                  "Manage S3 Express access points, prefix scopes, and access point policies for this directory bucket.",
                )}
          </p>
          {accessPoints.length > 0 ? (
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={t("Filter access points by name, alias, or directory bucket")}
              aria-label={t("Filter access points by name, alias, or directory bucket")}
              clearable
              className="max-w-md"
            />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadAccessPoints()} disabled={loading || mutating}>
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Refresh")}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setCreateError("")
              if (!bucketName && !targetBucketInput && directoryBuckets[0]?.Name) {
                setTargetBucketInput(directoryBuckets[0].Name)
              }
              setCreateOpen(true)
            }}
            disabled={mutating || (!isGlobalView && !resolvedZoneId)}
          >
            <RiAddLine className="size-4" aria-hidden />
            {t("Create Access Point")}
          </Button>
        </div>
      </div>

      {loadError ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>{t("Access points unavailable")}</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status">
          <Spinner className="size-4" />
          <span>{t("Loading")}</span>
        </div>
      ) : !loadError && filteredAccessPoints.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {search.trim()
            ? t("No access points match the current filter.")
            : isGlobalView
              ? t("No directory access points have been created in this account yet.")
              : t("No access points configured for this directory bucket.")}
        </p>
      ) : (
        <ul className="divide-y border-t" aria-label={t("Access Points")}>
          {filteredAccessPoints.map((ap) => {
            const alias = ap.alias || ap.name
            const apZone = parseAccessPointAlias(alias)?.zoneId || parseDirectoryBucketName(ap.bucket)?.zoneId
            const resolvedArn = resolveApArn(ap)
            return (
              <li key={ap.name} className="flex flex-col gap-3 py-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all font-mono text-sm font-medium">
                      <bdi dir="ltr">{ap.name}</bdi>
                    </span>
                    {apZone ? (
                      <Badge variant="secondary" className="font-mono text-[11px]">
                        <bdi dir="ltr">{apZone}</bdi>
                      </Badge>
                    ) : null}
                    {ap.networkOrigin ? <Badge variant="outline">{ap.networkOrigin}</Badge> : null}
                  </div>
                  {isGlobalView && ap.bucket ? (
                    <p className="break-all text-xs text-muted-foreground">
                      {t("Directory Bucket")}:{" "}
                      {onSelectBucket ? (
                        <button
                          type="button"
                          onClick={() => onSelectBucket(ap.bucket)}
                          className="font-mono text-primary hover:underline"
                        >
                          <bdi dir="ltr">{ap.bucket}</bdi>
                        </button>
                      ) : (
                        <code className="font-mono">
                          <bdi dir="ltr">{ap.bucket}</bdi>
                        </code>
                      )}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>{t("Alias")}:</span>
                    <code className="break-all font-mono">
                      <bdi dir="ltr">{alias}</bdi>
                    </code>
                    <CopyButton iconOnly value={alias} />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>ARN:</span>
                    <code className="break-all font-mono">
                      <bdi dir="ltr">{resolvedArn}</bdi>
                    </code>
                    <CopyButton iconOnly value={resolvedArn} />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onBrowseAlias && ap.bucket ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onBrowseAlias(alias, ap.bucket)}
                      disabled={mutating}
                    >
                      <RiFolderOpenLine className="size-4" aria-hidden />
                      {t("Browse Objects")}
                    </Button>
                  ) : null}
                  <Button variant="outline" size="sm" onClick={() => void openScopeEditor(ap)} disabled={mutating}>
                    <RiShieldKeyholeLine className="size-4" aria-hidden />
                    {t("Scope")}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void openPolicyEditor(ap)} disabled={mutating}>
                    <RiEdit2Line className="size-4" aria-hidden />
                    {t("Policy")}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void openTagsEditor(ap)} disabled={mutating}>
                    <RiPriceTag3Line className="size-4" aria-hidden />
                    {t("Tags")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setDeleteTarget(ap)}
                    disabled={mutating}
                    className="text-destructive"
                  >
                    <RiDeleteBin5Line className="size-4" aria-hidden />
                    {t("Delete")}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {/* Create Access Point Dialog */}
      <Dialog open={createOpen} onOpenChange={(open) => !mutating && setCreateOpen(open)} disablePointerDismissal>
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("Create Access Point")}</DialogTitle>
            {effectiveCreateBucket ? (
              <DialogDescription className="break-all font-mono">
                <bdi dir="ltr">{effectiveCreateBucket}</bdi>
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {createError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{createError}</AlertDescription>
              </Alert>
            ) : null}

            {isGlobalView ? (
              <Field>
                <FieldLabel htmlFor="ap-target-bucket">{t("Directory Bucket")}</FieldLabel>
                <FieldContent>
                  {directoryBuckets.length > 0 ? (
                    <Select
                      value={targetBucketInput}
                      onValueChange={(value) => {
                        setTargetBucketInput(value ?? "")
                        setCreateError("")
                      }}
                    >
                      <SelectTrigger id="ap-target-bucket" aria-label={t("Directory Bucket")}>
                        <SelectValue placeholder={t("Select directory bucket")} />
                      </SelectTrigger>
                      <SelectContent>
                        {directoryBuckets.map((b) => (
                          <SelectItem key={b.Name} value={b.Name}>
                            <span className="font-mono text-xs">{b.Name}</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      id="ap-target-bucket"
                      value={targetBucketInput}
                      onChange={(e) => {
                        setTargetBucketInput(e.target.value)
                        setCreateError("")
                      }}
                      placeholder="ml-train--use1-az1--x-s3"
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                    />
                  )}
                </FieldContent>
              </Field>
            ) : null}

            <Field>
              <FieldLabel htmlFor="ap-base-name">{t("Access Point Name")}</FieldLabel>
              <FieldContent>
                <Input
                  id="ap-base-name"
                  value={apBaseName}
                  onChange={(e) => {
                    setApBaseName(e.target.value)
                    setCreateError("")
                  }}
                  placeholder="analytics-ro"
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                />
              </FieldContent>
              <FieldDescription>
                {t("Access Point Alias")}:{" "}
                <code className="font-mono text-foreground">
                  <bdi dir="ltr">{previewAlias || `<name>--${resolvedZoneId || "<az-id>"}--xa-s3`}</bdi>
                </code>
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="ap-create-prefixes">{t("Scope Prefixes")}</FieldLabel>
              <FieldContent>
                <Textarea
                  id="ap-create-prefixes"
                  value={createPrefixes}
                  onChange={(e) => setCreatePrefixes(e.target.value)}
                  placeholder={"logs/\nanalytics/"}
                  className="min-h-20 font-mono text-xs"
                  spellCheck={false}
                  dir="ltr"
                />
              </FieldContent>
              <FieldDescription>
                {t("One prefix per line or comma-separated. Leave blank for all prefixes.")}
              </FieldDescription>
            </Field>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{t("Scope Permissions")}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {ACCESS_POINT_SCOPE_PERMISSIONS.map((perm) => (
                  <label key={perm} className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={createPermissions.includes(perm)}
                      onCheckedChange={() => togglePermission(createPermissions, setCreatePermissions, perm)}
                    />
                    <span className="font-mono text-xs">{perm}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={mutating}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleCreate()} disabled={mutating || !isAliasValid}>
              {mutating ? <Spinner className="size-4" /> : null}
              {t("Create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Policy Dialog */}
      <Dialog
        open={policyTarget !== null}
        onOpenChange={(open) => !mutating && !open && setPolicyTarget(null)}
        disablePointerDismissal
      >
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("Access Point Policy")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{policyTarget?.name}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {policyLoading ? (
              <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                <Spinner className="size-4" />
                <span>{t("Loading")}</span>
              </div>
            ) : (
              <Field>
                <FieldLabel htmlFor="ap-policy-json">{t("Policy Content")}</FieldLabel>
                <FieldContent>
                  <Textarea
                    id="ap-policy-json"
                    value={policyJson}
                    onChange={(e) => {
                      setPolicyJson(e.target.value)
                      setPolicyError("")
                    }}
                    className="min-h-56 font-mono text-xs"
                    spellCheck={false}
                    dir="ltr"
                    aria-invalid={Boolean(policyError)}
                  />
                </FieldContent>
                <FieldError>{policyError || undefined}</FieldError>
              </Field>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="outline"
              className="text-destructive"
              onClick={() => void handleDeletePolicy()}
              disabled={mutating || policyLoading}
            >
              {t("Delete")}
            </Button>
            <Button variant="outline" onClick={() => setPolicyTarget(null)} disabled={mutating}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleSavePolicy()} disabled={mutating || policyLoading}>
              {mutating ? <Spinner className="size-4" /> : null}
              {t("Save Policy")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Scope Dialog */}
      <Dialog
        open={scopeTarget !== null}
        onOpenChange={(open) => !mutating && !open && setScopeTarget(null)}
        disablePointerDismissal
      >
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("Access Point Scope")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{scopeTarget?.name}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {scopeError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{scopeError}</AlertDescription>
              </Alert>
            ) : null}
            {scopeLoading ? (
              <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                <Spinner className="size-4" />
                <span>{t("Loading")}</span>
              </div>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="ap-scope-prefixes">{t("Scope Prefixes")}</FieldLabel>
                  <FieldContent>
                    <Textarea
                      id="ap-scope-prefixes"
                      value={scopePrefixes}
                      onChange={(e) => setScopePrefixes(e.target.value)}
                      placeholder={"logs/\nanalytics/"}
                      className="min-h-24 font-mono text-xs"
                      spellCheck={false}
                      dir="ltr"
                    />
                  </FieldContent>
                  <FieldDescription>
                    {t("One prefix per line or comma-separated. Leave blank for all prefixes.")}
                  </FieldDescription>
                </Field>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">{t("Scope Permissions")}</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {ACCESS_POINT_SCOPE_PERMISSIONS.map((perm) => (
                      <label key={perm} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={scopePermissions.includes(perm)}
                          onCheckedChange={() => togglePermission(scopePermissions, setScopePermissions, perm)}
                        />
                        <span className="font-mono text-xs">{perm}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setScopeTarget(null)} disabled={mutating}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleSaveScope()} disabled={mutating || scopeLoading}>
              {mutating ? <Spinner className="size-4" /> : null}
              {t("Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tags Dialog */}
      <Dialog
        open={tagsTarget !== null}
        onOpenChange={(open) => !mutating && !open && setTagsTarget(null)}
        disablePointerDismissal
      >
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("Tags")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{tagsTarget ? resolveApArn(tagsTarget) : ""}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {tagsError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{tagsError}</AlertDescription>
              </Alert>
            ) : null}
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <Input
                value={newTagKey}
                onChange={(e) => setNewTagKey(e.target.value)}
                placeholder={t("Tag Key")}
                aria-label={t("Tag Key")}
                dir="ltr"
              />
              <Input
                value={newTagValue}
                onChange={(e) => setNewTagValue(e.target.value)}
                placeholder={t("Tag Value")}
                aria-label={t("Tag Value")}
                dir="ltr"
              />
              <Button onClick={() => void handleAddApTag()} disabled={mutating || !newTagKey.trim()}>
                <RiAddLine className="size-4" aria-hidden />
                {t("Add")}
              </Button>
            </div>
            {tagsLoading ? (
              <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                <Spinner className="size-4" />
                <span>{t("Loading")}</span>
              </div>
            ) : apTags.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("No tags configured.")}</p>
            ) : (
              <ul className="divide-y border">
                {apTags.map((tag) => (
                  <li key={tag.key} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0 font-mono">
                      <span className="font-medium">{tag.key}</span>
                      <span className="text-muted-foreground"> = {tag.value}</span>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`${t("Delete")} ${tag.key}`}
                      onClick={() => void handleRemoveApTag(tag.key)}
                      disabled={mutating}
                    >
                      <RiCloseLine className="size-4" aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTagsTarget(null)} disabled={mutating}>
              {t("Close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !mutating && !open && setDeleteTarget(null)}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete Access Point")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Deleting this access point invalidates its alias and active directory sessions.")}{" "}
              <span className="mt-1 block break-all font-mono">
                <bdi dir="ltr">{deleteTarget?.name}</bdi>
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="outline" disabled={mutating}>
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className={cn(DANGER_BUTTON_CLASS)}
              disabled={mutating}
              onClick={(event) => {
                event.preventDefault()
                void handleDeleteAccessPoint()
              }}
            >
              {t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
