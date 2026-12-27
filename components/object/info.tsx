"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiDownloadLine, RiEyeLine, RiPriceTag3Line, RiFileList2Line, RiLockLine, RiCloseLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Spinner } from "@/components/ui/spinner"
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
} from "@/components/ui/drawer"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { ItemContent } from "@/components/ui/item"
import { Field, FieldContent, FieldLabel } from "@/components/ui/field"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { CopyInput } from "@/components/copy-input"
import { DateTimePicker } from "@/components/datetime-picker"
import { useObject } from "@/hooks/use-object"
import { useAdmin } from "@/contexts/api-context"
import type { Inspection } from "@/lib/admin-objects"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { useMessage } from "@/lib/feedback/message"
import { useDialog } from "@/lib/feedback/dialog"
import { downloadUrl } from "@/lib/export-file"
import { getAttachmentContentDisposition } from "@/lib/content-disposition"
import { createObjectPreviewInfo } from "@/lib/object-preview"
import { normalizeDateToIso } from "@/lib/safe-date"
import { formatDateTimeWithOffset } from "@/lib/functions"
import {
  getDefaultObjectRetentionDate,
  getMinimumObjectRetentionDate,
  isObjectLegalHoldEnabled,
  isObjectRetentionDateInFuture,
  shouldShowObjectRetentionAction,
  toObjectRetentionRequestValue,
} from "@/lib/object-lock.js"
import { ObjectVersions } from "@/components/object/versions"
import { ObjectIdentifiers } from "@/components/object/identifiers"
import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { prefixPresignedUrl } from "@/lib/api-prefix-middleware"
import { useS3 } from "@/contexts/s3-context"
import { CopyButton } from "@/components/copy-button"

const ONE_WEEK_SECONDS = 7 * 24 * 60 * 60

interface ObjectInfoProps {
  bucketName: string
  objectKey: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onRefresh?: () => void
  onPreview: (params: { key?: string; data?: Record<string, unknown> }) => void
}

export function ObjectInfo({ bucketName, objectKey, open, onOpenChange, onPreview }: ObjectInfoProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const dialog = useDialog()
  const objectApi = useObject(bucketName)
  const { inspectObject } = useAdmin()
  const { canCapability, mayCapability, checkCapability, hasPendingChecks } = usePermissions()
  const client = useS3()

  const [inspection, setInspection] = React.useState<Inspection | null>()
  const [inspectError, setInspectError] = React.useState("")
  const [showActions, setShowActions] = React.useState(false)
  const [object, setObject] = React.useState<Record<string, unknown> | null>(null)
  const [tags, setTags] = React.useState<Array<{ Key: string; Value: string }>>([])
  const [lockStatus, setLockStatus] = React.useState(false)
  const [retention, setRetention] = React.useState("")
  const [retainUntilDate, setRetainUntilDate] = React.useState("")
  const [retentionMode, setRetentionMode] = React.useState<"COMPLIANCE" | "GOVERNANCE">("GOVERNANCE")
  const [minRetentionDate, setMinRetentionDate] = React.useState(() => getMinimumObjectRetentionDate())
  const [signedUrl, setSignedUrl] = React.useState("")
  const [showTagView, setShowTagView] = React.useState(false)
  const [showRetentionView, setShowRetentionView] = React.useState(false)
  const [showVersions, setShowVersions] = React.useState(false)
  const [tagFormValue, setTagFormValue] = React.useState({
    Key: "",
    Value: "",
  })
  const [expirationDays, setExpirationDays] = React.useState(0)
  const [expirationHours, setExpirationHours] = React.useState(2)
  const [expirationMinutes, setExpirationMinutes] = React.useState(0)
  const [expirationError, setExpirationError] = React.useState("")
  const [totalExpirationSeconds, setTotalExpirationSeconds] = React.useState(0)
  const [isExpirationValid, setIsExpirationValid] = React.useState(false)
  const [isGeneratingUrl, setIsGeneratingUrl] = React.useState(false)
  const [isUpdatingRetention, setIsUpdatingRetention] = React.useState(false)
  const updatingRetentionRef = React.useRef(false)
  const [isUpdatingTags, setIsUpdatingTags] = React.useState(false)
  const updatingTagsRef = React.useRef(false)
  const requestIdRef = React.useRef(0)
  const retentionDialogContentRef = React.useRef<HTMLDivElement>(null)
  const resolvedObjectKey = objectKey ?? ""
  const objectPermissionContext = React.useMemo(
    () => ({
      bucket: bucketName,
      objectKey: resolvedObjectKey || undefined,
    }),
    [bucketName, resolvedObjectKey],
  )
  const legacy = inspection === null
  const active = !!resolvedObjectKey && open && (legacy || showActions)
  const readable = (state?: string) => state === "AVAILABLE" || state === "NOT_CONFIGURED"
  const sectionLabel = (state?: string) =>
    state === "NOT_CONFIGURED"
      ? t("Not configured")
      : state === "PERMISSION_DENIED"
        ? t("Access Denied")
        : t("Unavailable")
  const canDownloadObject = active && canCapability("objects.download", objectPermissionContext)
  const canPreviewObject = active && canCapability("objects.preview", objectPermissionContext)
  const canViewObjectTags = legacy && active && canCapability("objects.tag.view", objectPermissionContext)
  const modifyTags = inspection?.tags.data?.modify
  const canEditObjectTags =
    active && (legacy ? mayCapability("objects.tag.edit", objectPermissionContext) : !!modifyTags)
  const canViewVersions =
    active && canCapability("objects.version.list", { bucket: bucketName, prefix: resolvedObjectKey })
  const canEditLegalHold =
    active &&
    (legacy || readable(inspection?.legalHold.state)) &&
    mayCapability("objects.legalHold.edit", objectPermissionContext)
  const canEditRetention =
    active &&
    (legacy || readable(inspection?.retention.state)) &&
    mayCapability("objects.retention.edit", objectPermissionContext)
  const canShareObject = active && canCapability("objects.share", objectPermissionContext)
  useCapabilityChecks(
    active && legacy
      ? [
          { capability: "objects.download", context: objectPermissionContext },
          { capability: "objects.preview", context: objectPermissionContext },
          { capability: "objects.tag.view", context: objectPermissionContext },
          { capability: "objects.tag.edit", context: objectPermissionContext },
          { capability: "objects.version.list", context: { bucket: bucketName, prefix: resolvedObjectKey } },
          { capability: "objects.legalHold.edit", context: objectPermissionContext },
          { capability: "objects.retention.edit", context: objectPermissionContext },
          { capability: "objects.share", context: objectPermissionContext },
        ]
      : [],
  )
  const showRetentionAction = shouldShowObjectRetentionAction({
    canEditRetention,
  })

  const formatDuration = (seconds: number) => {
    if (seconds === 0) return ""
    const days = Math.floor(seconds / (24 * 60 * 60))
    const hours = Math.floor((seconds % (24 * 60 * 60)) / (60 * 60))
    const minutes = Math.floor((seconds % (60 * 60)) / 60)
    const parts: string[] = []
    if (days > 0) parts.push(`${days} ${t("Days")}`)
    if (hours > 0) parts.push(`${hours} ${t("Hours")}`)
    if (minutes > 0) parts.push(`${minutes} ${t("Minutes")}`)
    return parts.join(" ")
  }

  const validateExpiration = React.useCallback((): boolean => {
    setExpirationError("")
    const days = Number(expirationDays) || 0
    const hours = Number(expirationHours) || 0
    const minutes = Number(expirationMinutes) || 0

    if (isNaN(days) || isNaN(hours) || isNaN(minutes)) return false
    if (minutes < 0 || minutes > 59) {
      setExpirationError(t("Minutes must be between 0 and 59"))
      return false
    }
    if (hours < 0) {
      setExpirationError(t("Hours must be between 0 and 23"))
      return false
    }
    if (days > 0 && hours > 23) {
      setExpirationError(t("Hours must be between 0 and 23"))
      return false
    }
    if (days === 0 && hours > 24) {
      setExpirationError(t("Hours must be between 0 and 24 when days is 0"))
      return false
    }
    if (days < 0 || days > 7) {
      setExpirationError(t("Days must be between 0 and 7"))
      return false
    }

    let finalDays = days
    let finalHours = hours
    if (hours === 24 && days === 0) {
      finalDays = 1
      finalHours = 0
    }
    const totalSeconds = finalDays * 24 * 60 * 60 + finalHours * 60 * 60 + minutes * 60
    if (totalSeconds > ONE_WEEK_SECONDS) {
      setExpirationError(t("Total duration cannot exceed 7 days"))
      return false
    }
    if (totalSeconds === 0) {
      setTotalExpirationSeconds(0)
      return false
    }

    setTotalExpirationSeconds(totalSeconds)
    return true
  }, [expirationDays, expirationHours, expirationMinutes, t])

  React.useEffect(() => {
    setIsExpirationValid(validateExpiration())
  }, [expirationDays, expirationHours, expirationMinutes, validateExpiration])

  const loadObjectInfo = React.useCallback(
    async (key: string, requestId: number, signal?: AbortSignal) => {
      const projection = await inspectObject(bucketName, { object: key }, signal)
      if (requestId !== requestIdRef.current) return false
      setInspection(projection ?? null)
      const info = projection ? projection.metadata : await objectApi.getObjectInfo(key)
      if (requestId !== requestIdRef.current) return false
      setObject(info as Record<string, unknown>)
      if (projection) {
        setTags(projection.tags.data?.values ?? [])
        setLockStatus(projection.legalHold.data ?? false)
        const rule = projection.retention.data
        setRetention(rule?.mode ?? "")
        setRetainUntilDate(rule?.retainUntilTime ?? "")
        setRetentionMode(rule?.mode ?? "GOVERNANCE")
      } else setLockStatus(isObjectLegalHoldEnabled(info))
      setExpirationDays(0)
      setExpirationHours(2)
      setExpirationMinutes(0)
      setSignedUrl("")
      setExpirationError("")
      setTotalExpirationSeconds(2 * 60 * 60)
      setIsExpirationValid(true)
      setIsGeneratingUrl(false)
      return !projection
    },
    [objectApi, bucketName, inspectObject],
  )

  const fetchTags = React.useCallback(
    async (key: string, requestId: number) => {
      try {
        const response = await objectApi.getObjectTags(key)
        if (requestId !== requestIdRef.current) return
        setTags(response)
      } catch {
        if (requestId !== requestIdRef.current) return
        setTags([])
      }
    },
    [objectApi],
  )

  const fetchRetention = React.useCallback(
    async (key: string, requestId: number) => {
      try {
        const response = await objectApi.getObjectRetention(key)
        if (requestId !== requestIdRef.current) return
        setRetention(response.Mode ?? "")
        setRetainUntilDate(response.RetainUntilDate ?? "")
        setRetentionMode(response.Mode === "COMPLIANCE" ? "COMPLIANCE" : "GOVERNANCE")
      } catch {
        if (requestId !== requestIdRef.current) return
        setRetention("")
        setRetainUntilDate("")
      }
    },
    [objectApi],
  )

  const fetchLegalHold = React.useCallback(
    async (key: string, requestId: number) => {
      try {
        const response = await objectApi.getObjectLegalHold(key)
        if (requestId !== requestIdRef.current) return
        if (response.Status) {
          setLockStatus(isObjectLegalHoldEnabled(response))
        }
      } catch {
        // Keep the HeadObject fallback state when a server does not support the dedicated legal hold API.
      }
    },
    [objectApi],
  )

  const loadObjectInfoRef = React.useRef(loadObjectInfo)
  const fetchTagsRef = React.useRef(fetchTags)
  const fetchRetentionRef = React.useRef(fetchRetention)
  const fetchLegalHoldRef = React.useRef(fetchLegalHold)

  React.useEffect(() => {
    loadObjectInfoRef.current = loadObjectInfo
    fetchTagsRef.current = fetchTags
    fetchRetentionRef.current = fetchRetention
    fetchLegalHoldRef.current = fetchLegalHold
  }, [loadObjectInfo, fetchTags, fetchRetention, fetchLegalHold])

  React.useEffect(() => {
    const requestId = ++requestIdRef.current
    const controller = new AbortController()
    setShowActions(false)
    setShowTagView(false)
    setTagFormValue({ Key: "", Value: "" })
    setShowRetentionView(false)
    setShowVersions(false)
    setInspection(undefined)
    setInspectError("")
    if (open && objectKey) {
      const key = objectKey
      setObject(null)
      setTags([])
      setLockStatus(false)
      setRetention("")
      setRetainUntilDate("")
      setSignedUrl("")
      loadObjectInfoRef
        .current(key, requestId, controller.signal)
        .then((current) => {
          if (!current || requestId !== requestIdRef.current) return
          return Promise.all([
            fetchTagsRef.current(key, requestId),
            fetchRetentionRef.current(key, requestId),
            fetchLegalHoldRef.current(key, requestId),
          ])
        })
        .catch((error) => {
          if (requestId !== requestIdRef.current) return
          setInspectError(error?.status === 403 ? t("Access Denied") : t("Object details unavailable"))
          message.error(t("Failed to fetch object info"))
          setObject(null)
        })
    } else {
      setObject(null)
      setTags([])
      setLockStatus(false)
      setRetention("")
      setRetainUntilDate("")
      setSignedUrl("")
    }
    return () => {
      requestIdRef.current += 1
      controller.abort()
    }
  }, [open, bucketName, objectKey, inspectObject, message, t])

  const download = async () => {
    if (!canDownloadObject || !resolvedObjectKey) return
    try {
      if (!(await checkCapability("objects.download", objectPermissionContext))) {
        message.error(t("Access Denied"))
        return
      }
      const filename = resolvedObjectKey.split("/").pop() ?? ""
      const url = await objectApi.getSignedUrl(resolvedObjectKey, 3600, getAttachmentContentDisposition(filename))
      downloadUrl(url, filename)
      message.success(t("Download ready"))
    } catch (err) {
      message.error((err as Error)?.message ?? t("Download Failed"))
    }
  }

  const handlePreviewVersion = async (versionId: string) => {
    if (!resolvedObjectKey) return
    try {
      const key = resolvedObjectKey
      const version = versionId === "00000000-0000-0000-0000-000000000000" ? undefined : versionId
      if (!(await checkCapability("objects.version.preview", { bucket: bucketName, objectKey: key, versionId }))) {
        message.error(t("Access Denied"))
        return
      }
      const [head, signed] = await Promise.all([
        inspectObject(bucketName, { object: key, versionId: version }).then(async (projection) =>
          projection
            ? projection.metadata
            : client.send(
                new HeadObjectCommand({
                  Bucket: bucketName,
                  Key: key,
                  VersionId: version,
                }),
              ),
        ),
        getSignedUrl(
          client,
          new GetObjectCommand({
            Bucket: bucketName,
            Key: key,
            VersionId: version,
          }),
          { expiresIn: 3600 },
        ).then((url) => prefixPresignedUrl(client, url, bucketName)),
      ])
      const data = createObjectPreviewInfo(key, { ...head, SignedUrl: signed }, version)
      setShowVersions(false)
      onPreview({ key, data })
    } catch (err) {
      message.error((err as Error)?.message ?? t("Failed to fetch versions"))
    }
  }
  const toggleLegalHold = async () => {
    if (!canEditLegalHold || !resolvedObjectKey) return
    const requestId = requestIdRef.current
    const enabled = !lockStatus
    const legalHoldStatus = enabled ? "ON" : "OFF"
    try {
      if (!(await checkCapability("objects.legalHold.edit", { ...objectPermissionContext, legalHoldStatus }))) {
        message.error(t("Access Denied"))
        return
      }
      await objectApi.setLegalHold(resolvedObjectKey, enabled)
      if (requestId !== requestIdRef.current) return
      setLockStatus(enabled)
      message.success(t("Update Success"))
    } catch (err) {
      if (requestId !== requestIdRef.current) return
      message.error((err as Error)?.message ?? t("Update Failed"))
    }
  }

  const generateTemporaryUrl = async () => {
    if (!canShareObject || !resolvedObjectKey || isGeneratingUrl) return
    if (!validateExpiration()) {
      message.error(expirationError || t("Please enter a valid expiration time"))
      return
    }
    const requestId = requestIdRef.current
    setIsGeneratingUrl(true)
    try {
      if (!(await checkCapability("objects.share", objectPermissionContext))) {
        message.error(t("Access Denied"))
        return
      }
      const url = await objectApi.getSignedUrl(resolvedObjectKey, totalExpirationSeconds)
      if (requestId !== requestIdRef.current) return
      setSignedUrl(url)
      message.success(t("URL generated successfully"))
    } catch (err) {
      if (requestId !== requestIdRef.current) return
      message.error((err as Error)?.message ?? t("Failed to generate URL"))
    } finally {
      if (requestId === requestIdRef.current) setIsGeneratingUrl(false)
    }
  }

  const saveTagChange = async (change: string | { Key: string; Value: string }) => {
    if (!canEditObjectTags || !resolvedObjectKey || updatingTagsRef.current) return
    const requestId = requestIdRef.current
    const removing = typeof change === "string"
    updatingTagsRef.current = true
    setIsUpdatingTags(true)
    try {
      if (inspection && modifyTags) {
        const next = await modifyTags(
          removing ? { remove: [change] } : { upsert: [{ key: change.Key, value: change.Value }] },
        )
        if (requestId !== requestIdRef.current) return
        setInspection({ ...inspection, tags: { ...inspection.tags, data: next } })
        setTags(next.values)
      } else if (legacy) {
        const next = removing ? tags.filter((tag) => tag.Key !== change) : [...tags, change]
        const requestTags = Object.fromEntries(
          next.filter((tag) => tag.Key && tag.Value).map((tag) => [tag.Key, tag.Value]),
        )
        const nextTags = Object.entries(requestTags).map(([Key, Value]) => ({ Key, Value }))
        if (!(await checkCapability("objects.tag.edit", { ...objectPermissionContext, requestTags }))) {
          message.error(t("Access Denied"))
          return
        }
        if (requestId !== requestIdRef.current) return
        await objectApi.putObjectTags(resolvedObjectKey, nextTags)
        if (requestId !== requestIdRef.current) return
        setTags(nextTags)
      } else return
      if (!removing) setTagFormValue({ Key: "", Value: "" })
      message.success(removing ? t("Delete Success") : t("Create Success"))
    } catch (err) {
      if (requestId !== requestIdRef.current) return
      const status = (err as { status?: number })?.status
      if (status === 409) message.error(t("Configuration changed. Refresh and try again."))
      else if (status === 403) message.error(t("Access Denied"))
      else if (err instanceof RangeError || status === 400) message.error(t("Please fill in the correct format"))
      else message.error((err as Error)?.message ?? (removing ? t("Delete Failed") : t("Create Failed")))
    } finally {
      updatingTagsRef.current = false
      setIsUpdatingTags(false)
    }
  }

  const submitTagForm = async () => {
    if (!canEditObjectTags || updatingTagsRef.current) return
    const Key = tagFormValue.Key.trim()
    const Value = tagFormValue.Value.trim()
    if (!Key || (legacy && !Value)) {
      message.error(t("Please fill in the correct format"))
      return
    }
    await saveTagChange({ Key, Value })
  }

  const confirmDeleteTag = (tagKey: string) => {
    if (updatingTagsRef.current) return
    dialog.warning({
      title: t("Delete Tag"),
      content: t("Are you sure you want to delete this tag?"),
      positiveText: t("Confirm"),
      negativeText: t("Cancel"),
      onPositiveClick: () => saveTagChange(tagKey),
    })
  }

  const submitRetention = async () => {
    if (updatingRetentionRef.current) return
    if (!resolvedObjectKey) {
      message.error(t("Failed to fetch object info"))
      return
    }
    if (!canEditRetention) {
      message.error(t("Update Failed"))
      return
    }
    if (!isObjectRetentionDateInFuture(retainUntilDate)) {
      message.error(t("The retain until date must be in the future"))
      return
    }

    updatingRetentionRef.current = true
    setIsUpdatingRetention(true)
    try {
      const requestRetention = {
        Mode: retentionMode,
        RetainUntilDate: toObjectRetentionRequestValue(retainUntilDate),
      }
      if (
        !(await checkCapability("objects.retention.edit", {
          ...objectPermissionContext,
          retentionMode: requestRetention.Mode,
          retainUntilDate: requestRetention.RetainUntilDate,
        }))
      ) {
        message.error(t("Access Denied"))
        return
      }
      await objectApi.putObjectRetention(resolvedObjectKey, requestRetention)
      message.success(t("Update Success"))
      setShowRetentionView(false)
      void fetchRetention(resolvedObjectKey, requestIdRef.current)
    } catch (err) {
      message.error((err as Error)?.message ?? t("Update Failed"))
    } finally {
      updatingRetentionRef.current = false
      setIsUpdatingRetention(false)
    }
  }

  const resetRetention = async () => {
    if (updatingRetentionRef.current) return
    if (!resolvedObjectKey) {
      message.error(t("Failed to fetch object info"))
      return
    }
    if (!canEditRetention) {
      message.error(t("Update Failed"))
      return
    }

    updatingRetentionRef.current = true
    setIsUpdatingRetention(true)
    try {
      const requestRetention = { Mode: "GOVERNANCE" as const }
      if (
        !(await checkCapability("objects.retention.edit", {
          ...objectPermissionContext,
          retentionMode: requestRetention.Mode,
        }))
      ) {
        message.error(t("Access Denied"))
        return
      }
      await objectApi.putObjectRetention(resolvedObjectKey, requestRetention)
      message.success(t("Update Success"))
      void fetchRetention(resolvedObjectKey, requestIdRef.current)
    } catch (err) {
      message.error((err as Error)?.message ?? t("Update Failed"))
    } finally {
      updatingRetentionRef.current = false
      setIsUpdatingRetention(false)
    }
  }

  const lastModified = normalizeDateToIso((object?.LastModified as string | Date | undefined) ?? undefined)

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && (showTagView || showRetentionView || showVersions)) return
          onOpenChange(nextOpen)
        }}
        swipeDirection="right"
      >
        <DrawerContent className="data-[swipe-axis=x]:[--drawer-content-width:92vw] data-[swipe-axis=x]:sm:[--drawer-content-width:30rem]">
          <DrawerHeader className="relative gap-2 border-b p-5 pe-14">
            <DrawerTitle className="text-xl font-semibold">{t("Object Details")}</DrawerTitle>
            <DrawerDescription className="break-all">{resolvedObjectKey || bucketName}</DrawerDescription>
            <DrawerClose
              render={<Button variant="ghost" size="icon" className="absolute top-4 end-4" aria-label={t("Close")} />}
            >
              <RiCloseLine aria-hidden />
            </DrawerClose>
          </DrawerHeader>
          <div className="min-h-0 min-w-0 space-y-6 overflow-y-auto p-5">
            {inspectError && (
              <p role="alert" className="text-sm text-destructive">
                {inspectError}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {!legacy && (inspection || inspectError) && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-expanded={showActions}
                  onClick={() => setShowActions((current) => !current)}
                >
                  {t("Actions")}
                </Button>
              )}
              {!legacy &&
                showActions &&
                !canDownloadObject &&
                !canPreviewObject &&
                !canViewVersions &&
                !canShareObject &&
                !canEditObjectTags &&
                !canEditRetention &&
                !canEditLegalHold && (
                  <span className="text-sm text-muted-foreground">
                    {hasPendingChecks() ? t("Loading") : t("Access Denied")}
                  </span>
                )}
              {canDownloadObject ? (
                <Button variant="outline" size="sm" onClick={download}>
                  <RiDownloadLine className="size-4" aria-hidden />
                  {t("Download")}
                </Button>
              ) : null}
              {canPreviewObject ? (
                <Button variant="outline" size="sm" onClick={() => onPreview({ key: String(object?.Key ?? "") })}>
                  <RiEyeLine className="size-4" aria-hidden />
                  {t("Preview")}
                </Button>
              ) : null}
              {canViewObjectTags || canEditObjectTags ? (
                <Button variant="outline" size="sm" onClick={() => setShowTagView(true)}>
                  <RiPriceTag3Line className="size-4" aria-hidden />
                  {t("Set Tags")}
                </Button>
              ) : null}
              {canViewVersions ? (
                <Button variant="outline" size="sm" onClick={() => setShowVersions(true)}>
                  <RiFileList2Line className="size-4" aria-hidden />
                  {t("Versions")}
                </Button>
              ) : null}
              {showRetentionAction ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setMinRetentionDate(getMinimumObjectRetentionDate())
                    if (!retainUntilDate || !isObjectRetentionDateInFuture(retainUntilDate)) {
                      setRetainUntilDate(getDefaultObjectRetentionDate())
                    }
                    setShowRetentionView(true)
                  }}
                >
                  <RiLockLine className="size-4" aria-hidden />
                  {t("Retention")}
                </Button>
              ) : null}
            </div>

            <div className="space-y-6">
              <Tabs defaultValue="info" className="w-full">
                <TabsList className="mb-2 inline-flex h-9 items-center justify-center rounded-none bg-muted p-1 text-muted-foreground">
                  <TabsTrigger value="info" className="px-4">
                    {t("Info")}
                  </TabsTrigger>
                  <TabsTrigger value="metadata" className="px-4">
                    {t("Metadata")}
                  </TabsTrigger>
                </TabsList>
                <TabsContent
                  value="info"
                  className="space-y-4 outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
                >
                  <ItemContent className="min-w-0 space-y-3 text-sm overflow-hidden">
                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <span className="font-medium text-muted-foreground">{t("Object Name")}</span>
                      <span className="flex-1 truncate text-end" title={String(object?.Key ?? "")}>
                        {String(object?.Key ?? "")}
                      </span>
                      <CopyButton value={String(object?.Key ?? "")} iconOnly />
                    </div>
                    <ObjectIdentifiers bucketName={bucketName} objectKey={resolvedObjectKey} />
                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <span className="font-medium text-muted-foreground">{t("Object Size")}</span>
                      <span className="max-w-[60%] truncate text-end" title={String(object?.ContentLength ?? "-")}>
                        {formatBytes(
                          typeof object?.ContentLength === "number" || typeof object?.ContentLength === "bigint"
                            ? object.ContentLength
                            : undefined,
                          "-",
                        )}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <span className="font-medium text-muted-foreground">{t("Object Type")}</span>
                      <span className="max-w-[60%] truncate text-end" title={String(object?.ContentType ?? "")}>
                        {String(object?.ContentType ?? "-")}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <span className="font-medium text-muted-foreground">ETag</span>
                      <span className="max-w-[60%] truncate text-end" title={String(object?.ETag ?? "-")}>
                        {String(object?.ETag ?? "-")}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <span className="font-medium text-muted-foreground">{t("Last Modified Time")}</span>
                      <time
                        className="max-w-[60%] min-w-0 text-end"
                        dateTime={lastModified || undefined}
                        title={lastModified || undefined}
                        dir="ltr"
                      >
                        {formatDateTimeWithOffset(lastModified, "-")}
                      </time>
                    </div>
                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <label htmlFor="object-legal-hold" className="font-medium text-muted-foreground">
                        {t("Legal Hold")}
                      </label>
                      {!legacy &&
                      (!readable(inspection?.legalHold.state) ||
                        (inspection?.legalHold.state === "NOT_CONFIGURED" && !canEditLegalHold)) ? (
                        <span>{sectionLabel(inspection?.legalHold.state)}</span>
                      ) : (
                        <Switch
                          id="object-legal-hold"
                          checked={lockStatus}
                          onCheckedChange={toggleLegalHold}
                          disabled={!canEditLegalHold}
                        />
                      )}
                    </div>
                    <div className="flex flex-col gap-2">
                      <span className="font-medium text-muted-foreground">
                        {t("Retention")}
                        {t("Policy")}
                      </span>
                      <div className="flex flex-col gap-1">
                        <span className="truncate" title={retention}>
                          {retention || (inspection ? sectionLabel(inspection.retention.state) : "")}
                        </span>
                        {retainUntilDate && (
                          <span className="text-xs text-muted-foreground truncate" title={retainUntilDate}>
                            {retainUntilDate}
                          </span>
                        )}
                      </div>
                    </div>
                    {inspection && (
                      <div className="flex min-w-0 flex-col gap-2">
                        <span className="font-medium text-muted-foreground">
                          {t("Tags")}
                          {!modifyTags && <> · {t("Read-only")}</>}
                        </span>
                        {inspection.tags.data ? (
                          tags.length ? (
                            <ul className="flex flex-wrap gap-2">
                              {tags.map((tag) => (
                                <li key={tag.Key} className="break-all">
                                  {tag.Key}:{tag.Value}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <span>{t("No tags")}</span>
                          )
                        ) : (
                          <span>{sectionLabel(inspection.tags.state)}</span>
                        )}
                      </div>
                    )}
                  </ItemContent>
                </TabsContent>
                <TabsContent
                  value="metadata"
                  className="space-y-4 outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
                >
                  <ItemContent className="min-w-0 space-y-3 text-sm overflow-hidden">
                    <div className="flex items-center justify-between gap-3 min-w-0">
                      <span className="font-medium text-muted-foreground">{t("Content Type")}</span>
                      <span className="max-w-[60%] truncate text-end" title={String(object?.ContentType ?? "")}>
                        {String(object?.ContentType ?? "")}
                      </span>
                    </div>
                    {object &&
                      Object.entries(object?.Metadata ?? {}).map(([key, value]) => (
                        <React.Fragment key={key}>
                          <div className="flex items-center justify-between gap-3 min-w-0">
                            <span className="font-medium text-muted-foreground">{t(key)}</span>
                            <span className="max-w-[60%] truncate text-end" title={String(key)}>
                              {String(value)}
                            </span>
                          </div>
                        </React.Fragment>
                      ))}
                  </ItemContent>
                </TabsContent>
              </Tabs>
              {(legacy || canShareObject) && (
                <ItemContent className="min-w-0 space-y-3 text-sm overflow-hidden">
                  <div className="border-t pt-3 flex flex-col gap-3 min-w-0">
                    <span className="font-medium text-muted-foreground">{t("Temporary URL Expiration")}</span>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Input
                          name="temporary-url-expiration-days"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={7}
                          aria-label={t("Days")}
                          placeholder={t("Days")}
                          className="w-14 shrink-0"
                          value={expirationDays}
                          onChange={(e) => setExpirationDays(Number(e.target.value) || 0)}
                        />
                        <span className="text-sm text-muted-foreground whitespace-nowrap">{t("Days")}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Input
                          name="temporary-url-expiration-hours"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={expirationDays > 0 ? 23 : 24}
                          aria-label={t("Hours")}
                          placeholder={t("Hours")}
                          className="w-14 shrink-0"
                          value={expirationHours}
                          onChange={(e) => setExpirationHours(Number(e.target.value) || 0)}
                        />
                        <span className="text-sm text-muted-foreground whitespace-nowrap">{t("Hours")}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Input
                          name="temporary-url-expiration-minutes"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={59}
                          aria-label={t("Minutes")}
                          placeholder={t("Minutes")}
                          className="w-14 shrink-0"
                          value={expirationMinutes}
                          onChange={(e) => setExpirationMinutes(Number(e.target.value) || 0)}
                        />
                        <span className="text-sm text-muted-foreground whitespace-nowrap">{t("Minutes")}</span>
                      </div>
                      <Button
                        variant="default"
                        size="sm"
                        className="shrink-0"
                        disabled={!canShareObject || !resolvedObjectKey || !isExpirationValid || isGeneratingUrl}
                        onClick={generateTemporaryUrl}
                      >
                        {isGeneratingUrl ? <Spinner className="size-4" /> : null}
                        <span>{t("Generate URL")}</span>
                      </Button>
                    </div>
                    {expirationError && <div className="text-xs text-destructive">{expirationError}</div>}
                    {totalExpirationSeconds > 0 && (
                      <div className="text-xs text-muted-foreground">
                        {t("Total Duration")}: {formatDuration(totalExpirationSeconds)}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col gap-2 min-w-0 w-full">
                    <CopyInput value={signedUrl} readonly copyIcon className="min-w-0 flex-1" />
                    {signedUrl && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {t("This link will expire when your session ends or at the specified time.")}
                      </div>
                    )}
                  </div>
                </ItemContent>
              )}
            </div>
          </div>
        </DrawerContent>
      </Drawer>

      <Dialog
        open={showTagView}
        onOpenChange={(nextOpen) => {
          if (!updatingTagsRef.current) setShowTagView(nextOpen)
        }}
        disablePointerDismissal
      >
        <DialogContent className="sm:max-w-lg" aria-busy={isUpdatingTags}>
          <DialogHeader>
            <DialogTitle>{t("Set Tags")}</DialogTitle>
            <DialogDescription className="break-all font-mono">{resolvedObjectKey}</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => (
                <Badge
                  key={tag.Key}
                  variant="secondary"
                  className="h-auto max-w-full justify-start gap-1 pe-1 whitespace-normal"
                >
                  <span className="min-w-0 break-all" title={`${tag.Key}: ${tag.Value}`}>
                    {tag.Key}: {tag.Value}
                  </span>
                  {canEditObjectTags ? (
                    <button
                      type="button"
                      aria-label={t("Delete Tag")}
                      className="inline-flex size-6 shrink-0 items-center justify-center transition-colors hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
                      onClick={() => confirmDeleteTag(tag.Key)}
                      disabled={isUpdatingTags}
                    >
                      <RiCloseLine className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </Badge>
              ))}
            </div>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault()
                void submitTagForm()
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="object-tag-key">{t("Tag Key")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="object-tag-key"
                      name="object-tag-key"
                      value={tagFormValue.Key}
                      onChange={(e) => setTagFormValue((v) => ({ ...v, Key: e.target.value }))}
                      placeholder={t("Tag Key Placeholder")}
                      disabled={!canEditObjectTags || isUpdatingTags}
                    />
                  </FieldContent>
                </Field>
                <Field>
                  <FieldLabel htmlFor="object-tag-value">{t("Tag Value")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="object-tag-value"
                      name="object-tag-value"
                      value={tagFormValue.Value}
                      onChange={(e) =>
                        setTagFormValue((v) => ({
                          ...v,
                          Value: e.target.value,
                        }))
                      }
                      placeholder={t("Tag Value Placeholder")}
                      disabled={!canEditObjectTags || isUpdatingTags}
                    />
                  </FieldContent>
                </Field>
              </div>
            </form>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowTagView(false)} disabled={isUpdatingTags}>
              {t("Close")}
            </Button>
            <Button
              onClick={() => void submitTagForm()}
              disabled={!canEditObjectTags || !resolvedObjectKey || isUpdatingTags}
            >
              {isUpdatingTags ? <Spinner className="size-4" /> : null}
              {t("Add")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={showRetentionView}
        onOpenChange={(nextOpen) => {
          if (!updatingRetentionRef.current) setShowRetentionView(nextOpen)
        }}
        disablePointerDismissal
      >
        <DialogContent className="sm:max-w-lg" aria-busy={isUpdatingRetention}>
          <div ref={retentionDialogContentRef} className="contents">
            <DialogHeader>
              <DialogTitle>{t("Retention")}</DialogTitle>
              <DialogDescription className="break-all font-mono">{resolvedObjectKey}</DialogDescription>
            </DialogHeader>
            <DialogBody className="flex flex-col gap-3">
              <Field>
                <FieldLabel>{t("Retention Mode")}</FieldLabel>
                <FieldContent>
                  <RadioGroup
                    value={retentionMode}
                    onValueChange={(v) => setRetentionMode(v as "COMPLIANCE" | "GOVERNANCE")}
                    className="grid gap-2 sm:grid-cols-2"
                    disabled={!canEditRetention || isUpdatingRetention}
                  >
                    {[
                      { label: t("COMPLIANCE"), value: "COMPLIANCE" },
                      { label: t("GOVERNANCE"), value: "GOVERNANCE" },
                    ].map((opt) => (
                      <label
                        key={opt.value}
                        htmlFor={`object-retention-mode-${opt.value.toLowerCase()}`}
                        className="flex items-start gap-3 border border-border/50 p-3 cursor-pointer"
                      >
                        <RadioGroupItem
                          id={`object-retention-mode-${opt.value.toLowerCase()}`}
                          value={opt.value}
                          className="mt-0.5"
                        />
                        <span className="text-sm font-medium">{opt.label}</span>
                      </label>
                    ))}
                  </RadioGroup>
                </FieldContent>
              </Field>
              <Field>
                <FieldLabel>{t("Retention RetainUntilDate")}</FieldLabel>
                <FieldContent>
                  <DateTimePicker
                    value={retainUntilDate}
                    onChange={(value) => setRetainUntilDate(value ?? "")}
                    placeholder={t("Retention RetainUntilDate")}
                    min={minRetentionDate}
                    disabled={!canEditRetention || isUpdatingRetention}
                    portalContainer={retentionDialogContentRef}
                  />
                </FieldContent>
              </Field>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowRetentionView(false)}
                disabled={isUpdatingRetention}
              >
                {t("Cancel")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={resetRetention}
                disabled={!canEditRetention || isUpdatingRetention}
              >
                {t("Reset")}
              </Button>
              <Button
                type="button"
                variant="default"
                onClick={() => void submitRetention()}
                disabled={!canEditRetention || isUpdatingRetention}
              >
                {isUpdatingRetention ? <Spinner className="size-4" /> : null}
                {t("Confirm")}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <ObjectVersions
        bucketName={bucketName}
        objectKey={resolvedObjectKey}
        visible={showVersions}
        onClose={() => setShowVersions(false)}
        onPreview={handlePreviewVersion}
        onRefreshParent={() => {
          if (!objectKey) return
          const requestId = ++requestIdRef.current
          void loadObjectInfo(objectKey, requestId).catch(() => {
            if (requestId !== requestIdRef.current) return
            setObject(null)
            setInspection(undefined)
            setInspectError(t("Object details unavailable"))
          })
        }}
      />
    </>
  )
}
