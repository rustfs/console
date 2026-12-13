"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line, RiRefreshLine, RiShieldKeyholeLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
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
import { useS3ExpressActions } from "@/hooks/use-s3-express"
import { buildAccessPointAlias, isValidAccessPointAlias, parseDirectoryBucketName } from "@/lib/s3-express"
import {
  ACCESS_POINT_SCOPE_PERMISSIONS,
  type AccessPointScopePermission,
  type S3ControlAccessPointScope,
  type S3ControlAccessPointSummary,
} from "@/lib/s3-control"
import { cn } from "@/lib/utils"

interface BucketAccessPointsTabProps {
  bucketName: string
  zoneId?: string
  bucketArn?: string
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

export function BucketAccessPointsTab({ bucketName, zoneId, bucketArn }: BucketAccessPointsTabProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const expressActions = useS3ExpressActions()

  const resolvedZoneId = zoneId || parseDirectoryBucketName(bucketName)?.zoneId || ""

  const [accessPoints, setAccessPoints] = React.useState<S3ControlAccessPointSummary[]>([])
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [mutating, setMutating] = React.useState(false)

  // Create Access Point state
  const [createOpen, setCreateOpen] = React.useState(false)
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

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = React.useState<S3ControlAccessPointSummary | null>(null)

  const requestIdRef = React.useRef(0)

  const loadAccessPoints = React.useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setLoadError("")
    try {
      const items: S3ControlAccessPointSummary[] = []
      let nextToken: string | undefined
      const seen = new Set<string>()
      for (;;) {
        const res = await expressActions.listAccessPoints(bucketName, nextToken, bucketArn)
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
  const isAliasValid = previewAlias ? isValidAccessPointAlias(previewAlias, resolvedZoneId) : false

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
    if (!previewAlias || !isAliasValid) {
      setCreateError(t("Access point name must form a valid <name>--<az-id>--xa-s3 alias"))
      return
    }
    setCreateError("")
    setMutating(true)
    try {
      const prefixes = parsePrefixesInput(createPrefixes)
      const scope: S3ControlAccessPointScope | undefined =
        prefixes.length > 0 || createPermissions.length > 0 ? { prefixes, permissions: createPermissions } : undefined
      await expressActions.createAccessPoint({
        name: previewAlias,
        bucket: bucketName,
        bucketArn,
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
        bucketName,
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
        bucketName,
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
        bucketName,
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
        bucketName,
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
          bucketName,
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

  const handleDeleteAccessPoint = async () => {
    if (!deleteTarget || mutating) return
    setMutating(true)
    try {
      await expressActions.deleteAccessPoint(deleteTarget.name, {
        bucketName,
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {t("Manage S3 Express access points, prefix scopes, and access point policies for this directory bucket.")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadAccessPoints()} disabled={loading || mutating}>
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Refresh")}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setCreateError("")
              setCreateOpen(true)
            }}
            disabled={mutating || !resolvedZoneId}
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
      ) : !loadError && accessPoints.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("No access points configured for this directory bucket.")}</p>
      ) : (
        <ul className="divide-y border-t" aria-label={t("Access Points")}>
          {accessPoints.map((ap) => (
            <li key={ap.name} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-sm font-medium">
                    <bdi dir="ltr">{ap.name}</bdi>
                  </span>
                  {ap.networkOrigin ? <Badge variant="outline">{ap.networkOrigin}</Badge> : null}
                </div>
                {ap.alias ? (
                  <p className="break-all text-xs text-muted-foreground">
                    {t("Alias")}:{" "}
                    <code className="font-mono">
                      <bdi dir="ltr">{ap.alias}</bdi>
                    </code>
                  </p>
                ) : null}
                {ap.accessPointArn ? (
                  <p className="break-all text-xs text-muted-foreground">
                    ARN:{" "}
                    <code className="font-mono">
                      <bdi dir="ltr">{ap.accessPointArn}</bdi>
                    </code>
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void openScopeEditor(ap)} disabled={mutating}>
                  <RiShieldKeyholeLine className="size-4" aria-hidden />
                  {t("Scope")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void openPolicyEditor(ap)} disabled={mutating}>
                  <RiEdit2Line className="size-4" aria-hidden />
                  {t("Policy")}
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
          ))}
        </ul>
      )}

      {/* Create Access Point Dialog */}
      <Dialog open={createOpen} onOpenChange={(open) => !mutating && setCreateOpen(open)} disablePointerDismissal>
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("Create Access Point")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{bucketName}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {createError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{createError}</AlertDescription>
              </Alert>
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
