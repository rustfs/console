"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiDeleteBin5Line, RiRefreshLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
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
} from "@/components/dialog"
import { DANGER_BUTTON_CLASS } from "@/components/danger-button"
import { Identifier } from "@/components/vectors/shared"
import { useBucket } from "@/hooks/use-bucket"
import { useS3ExpressActions, useS3ExpressCapabilities } from "@/hooks/use-s3-express"
import { useSSE } from "@/hooks/use-sse"
import { isMissingBucketConfiguration } from "@/lib/bucket-configuration"
import { useMessage } from "@/lib/feedback/message"
import {
  buildDirectoryBucketArn,
  DEFAULT_RUSTFS_ACCOUNT_ID,
  parseDirectoryBucketName,
  S3_EXPRESS_POLICY_TEMPLATES,
} from "@/lib/s3-express"
import { cn } from "@/lib/utils"

export function DirectoryBucketPolicyPanel({ bucketName, bucketArn }: { bucketName: string; bucketArn?: string }) {
  const { t } = useTranslation()
  const message = useMessage()
  const { getBucketPolicy, putBucketPolicy, deleteBucketPolicy } = useBucket()
  const { capabilities } = useS3ExpressCapabilities()
  const resolvedArn =
    bucketArn || buildDirectoryBucketArn(bucketName, "us-east-1", capabilities.accountId || DEFAULT_RUSTFS_ACCOUNT_ID)

  const [policyText, setPolicyText] = React.useState("")
  const [hasStoredPolicy, setHasStoredPolicy] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState("")

  const loadPolicy = React.useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const resp = await getBucketPolicy(bucketName)
      if (resp?.Policy) {
        try {
          setPolicyText(JSON.stringify(JSON.parse(resp.Policy), null, 2))
        } catch {
          setPolicyText(resp.Policy)
        }
        setHasStoredPolicy(true)
      } else {
        setPolicyText("")
        setHasStoredPolicy(false)
      }
    } catch (err) {
      if (isMissingBucketConfiguration(err, "policy")) {
        setPolicyText("")
        setHasStoredPolicy(false)
      } else {
        setError((err as Error)?.message || t("Failed to load bucket policy"))
      }
    } finally {
      setLoading(false)
    }
  }, [bucketName, getBucketPolicy, t])

  React.useEffect(() => {
    void loadPolicy()
  }, [loadPolicy])

  const applyTemplate = (templateId: string) => {
    const tpl = S3_EXPRESS_POLICY_TEMPLATES.find((item) => item.id === templateId)
    if (!tpl) return
    const cloned = JSON.parse(JSON.stringify(tpl.policy)) as {
      Version: string
      Statement: Array<{ Principal?: unknown; Resource: string[] }>
    }
    cloned.Statement = cloned.Statement.map((stmt) => ({
      Principal: { AWS: "*" },
      ...stmt,
      Resource: stmt.Resource.map((res) => (res.includes(":accesspoint/") ? res : resolvedArn)),
    }))
    setPolicyText(JSON.stringify(cloned, null, 2))
    setError("")
  }

  const handleSave = async () => {
    if (saving) return
    try {
      const parsed = JSON.parse(policyText) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error()
      }
    } catch {
      setError(t("Policy format is invalid. Please check the JSON syntax."))
      return
    }
    setError("")
    setSaving(true)
    try {
      await putBucketPolicy(bucketName, policyText)
      setHasStoredPolicy(true)
      message.success(t("Save Policy"))
    } catch (err) {
      const msg = (err as Error)?.message || t("Edit Failed")
      setError(msg)
      message.error(msg)
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (saving) return
    setSaving(true)
    setError("")
    try {
      await deleteBucketPolicy(bucketName)
      setPolicyText("")
      setHasStoredPolicy(false)
      message.success(t("Delete Success"))
    } catch (err) {
      const msg = (err as Error)?.message || t("Delete Failed")
      setError(msg)
      message.error(msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {t("Control zonal session creation and directory bucket administration with s3express:* resource policies.")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {S3_EXPRESS_POLICY_TEMPLATES.map((tpl) => (
            <Button
              key={tpl.id}
              variant="outline"
              size="sm"
              onClick={() => applyTemplate(tpl.id)}
              disabled={loading || saving}
            >
              {t(tpl.labelKey)}
            </Button>
          ))}
          <Button variant="outline" size="sm" onClick={() => void loadPolicy()} disabled={loading || saving}>
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Refresh")}
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <span>{t("Loading")}</span>
        </div>
      ) : (
        <>
          <Field>
            <FieldLabel htmlFor="express-bucket-policy">{t("Bucket Policy JSON")}</FieldLabel>
            <FieldContent>
              <Textarea
                id="express-bucket-policy"
                value={policyText}
                onChange={(e) => {
                  setPolicyText(e.target.value)
                  setError("")
                }}
                placeholder={'{\n  "Version": "2012-10-17",\n  "Statement": []\n}'}
                className="min-h-64 font-mono text-xs"
                spellCheck={false}
                dir="ltr"
              />
            </FieldContent>
            <FieldError>{error || undefined}</FieldError>
          </Field>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {hasStoredPolicy ? (
              <Button
                variant="outline"
                className="text-destructive"
                onClick={() => void handleDelete()}
                disabled={saving}
              >
                <RiDeleteBin5Line className="size-4" aria-hidden />
                {t("Delete Policy")}
              </Button>
            ) : null}
            <Button onClick={() => void handleSave()} disabled={saving || !policyText.trim()}>
              {saving ? <Spinner className="size-4" /> : null}
              {t("Save Policy")}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function DirectoryBucketEncryptionPanel({ bucketName }: { bucketName: string }) {
  const { t } = useTranslation()
  const message = useMessage()
  const { getBucketEncryption, putBucketEncryption, deleteBucketEncryption } = useBucket()
  const { getKeyList } = useSSE()

  const [algorithm, setAlgorithm] = React.useState<"AES256" | "aws:kms">("AES256")
  const [kmsKeyId, setKmsKeyId] = React.useState("")
  const [availableKeys, setAvailableKeys] = React.useState<Array<{ id: string; label: string }>>([])
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState("")

  const loadEncryption = React.useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const [encRes, keysRes] = await Promise.allSettled([getBucketEncryption(bucketName), getKeyList({ limit: 100 })])
      if (keysRes.status === "fulfilled") {
        const list = ((keysRes.value as { keys?: Array<{ key_id?: string; description?: string }> })?.keys ?? [])
          .filter((k): k is { key_id: string; description?: string } => Boolean(k?.key_id))
          .map((k) => ({ id: k.key_id, label: k.description ? `${k.key_id} (${k.description})` : k.key_id }))
        setAvailableKeys(list)
      }
      if (encRes.status === "fulfilled") {
        const rule = encRes.value?.ServerSideEncryptionConfiguration?.Rules?.[0]
        const byDefault = rule?.ApplyServerSideEncryptionByDefault
        if (byDefault?.SSEAlgorithm === "aws:kms") {
          setAlgorithm("aws:kms")
          setKmsKeyId(byDefault.KMSMasterKeyID ?? "")
        } else {
          setAlgorithm("AES256")
          setKmsKeyId("")
        }
      } else if (!isMissingBucketConfiguration(encRes.reason, "encryption")) {
        setError((encRes.reason as Error)?.message || t("Failed to load bucket encryption"))
      }
    } finally {
      setLoading(false)
    }
  }, [bucketName, getBucketEncryption, getKeyList, t])

  React.useEffect(() => {
    void loadEncryption()
  }, [loadEncryption])

  const handleSave = async () => {
    if (saving) return
    if (algorithm === "aws:kms" && !kmsKeyId.trim()) {
      setError(t("A customer-managed KMS key ID or ARN is required for SSE-KMS on directory buckets."))
      return
    }
    setError("")
    setSaving(true)
    try {
      await putBucketEncryption(bucketName, {
        Rules: [
          {
            ApplyServerSideEncryptionByDefault: {
              SSEAlgorithm: algorithm,
              ...(algorithm === "aws:kms" ? { KMSMasterKeyID: kmsKeyId.trim() } : {}),
            },
            BucketKeyEnabled: algorithm === "aws:kms",
          },
        ],
      })
      message.success(t("Edit Success"))
      await loadEncryption()
    } catch (err) {
      const msg = (err as Error)?.message || t("Edit Failed")
      setError(msg)
      message.error(msg)
    } finally {
      setSaving(false)
    }
  }

  const handleResetToSseS3 = async () => {
    if (saving) return
    setSaving(true)
    setError("")
    try {
      await deleteBucketEncryption(bucketName)
      setAlgorithm("AES256")
      message.success(t("Reset to SSE-S3 (AES256)"))
      await loadEncryption()
    } catch (err) {
      const msg = (err as Error)?.message || t("Edit Failed")
      setError(msg)
      message.error(msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4 py-4">
      <Alert>
        <AlertTitle>{t("Always-On Directory Bucket Encryption")}</AlertTitle>
        <AlertDescription>
          {t(
            "Directory buckets are always encrypted at rest (SSE-S3 AES256 by default). Once bound to a customer-managed SSE-KMS key, the bucket instance remains permanently bound to that KMS key ID and enforces S3 Bucket Keys.",
          )}
        </AlertDescription>
      </Alert>

      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <span>{t("Loading")}</span>
        </div>
      ) : (
        <div className="space-y-4 border p-4">
          <Field>
            <FieldLabel>{t("Default Encryption Algorithm")}</FieldLabel>
            <FieldContent>
              <RadioGroup
                value={algorithm}
                onValueChange={(val) => {
                  setAlgorithm(val as "AES256" | "aws:kms")
                  setError("")
                }}
                className="grid gap-3 sm:grid-cols-2"
              >
                <label className="flex cursor-pointer items-start gap-2.5 border p-3 text-sm">
                  <RadioGroupItem value="AES256" className="mt-0.5" />
                  <div>
                    <p className="font-medium">SSE-S3 (AES256)</p>
                    <p className="text-xs text-muted-foreground">{t("Server-managed AES-256-GCM per-segment keys")}</p>
                  </div>
                </label>
                <label className="flex cursor-pointer items-start gap-2.5 border p-3 text-sm">
                  <RadioGroupItem value="aws:kms" className="mt-0.5" />
                  <div>
                    <p className="font-medium">SSE-KMS (aws:kms)</p>
                    <p className="text-xs text-muted-foreground">
                      {t("Customer-managed KMS key with S3 Bucket Key enabled")}
                    </p>
                  </div>
                </label>
              </RadioGroup>
            </FieldContent>
          </Field>

          {algorithm === "aws:kms" ? (
            <Field>
              <FieldLabel htmlFor="express-kms-key">{t("KMS Key ID or ARN")}</FieldLabel>
              <FieldContent className="space-y-2">
                {availableKeys.length > 0 ? (
                  <Select value={kmsKeyId} onValueChange={(val) => val && setKmsKeyId(val)}>
                    <SelectTrigger aria-label={t("Select KMS Key")}>
                      <SelectValue placeholder={t("Select KMS Key")} />
                    </SelectTrigger>
                    <SelectContent>
                      {availableKeys.map((k) => (
                        <SelectItem key={k.id} value={k.id}>
                          <span className="font-mono text-xs">{k.label}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                <Input
                  id="express-kms-key"
                  value={kmsKeyId}
                  onChange={(e) => setKmsKeyId(e.target.value)}
                  placeholder="arn:aws:kms:us-east-1:123456789012:key/..."
                  className="font-mono text-xs"
                  dir="ltr"
                />
              </FieldContent>
              <FieldDescription>{t("S3 Bucket Key is automatically enabled for SSE-KMS.")}</FieldDescription>
            </Field>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {algorithm === "aws:kms" ? (
              <Button variant="outline" onClick={() => void handleResetToSseS3()} disabled={saving}>
                {t("Revert Default to SSE-S3")}
              </Button>
            ) : null}
            <Button onClick={() => void handleSave()} disabled={saving}>
              {saving ? <Spinner className="size-4" /> : null}
              {t("Save")}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

export function DirectoryBucketPropertiesPanel({
  bucketName,
  bucketArn,
  zoneId,
  region,
  onDeleted,
}: {
  bucketName: string
  bucketArn: string
  zoneId?: string
  region?: string
  onDeleted: () => void
}) {
  const { t } = useTranslation()
  const message = useMessage()
  const expressActions = useS3ExpressActions()
  const { capabilities } = useS3ExpressCapabilities()
  const [confirmOpen, setConfirmOpen] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)

  const resolvedZone = zoneId || parseDirectoryBucketName(bucketName)?.zoneId || "-"
  const zonePools = capabilities.zones.find((z) => z.zoneId === resolvedZone)

  const handleDeleteBucket = async () => {
    if (deleting) return
    setDeleting(true)
    try {
      await expressActions.deleteDirectoryBucket(bucketName)
      message.success(t("Delete Success"))
      setConfirmOpen(false)
      onDeleted()
    } catch (err) {
      message.error((err as Error)?.message || t("Delete Failed"))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-6 py-4">
      <dl className="grid gap-4 border p-4 sm:grid-cols-2">
        <div className="space-y-1">
          <dt className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {t("Directory Bucket Name")}
          </dt>
          <dd className="break-all font-mono text-sm font-medium">
            <bdi dir="ltr">{bucketName}</bdi>
          </dd>
        </div>
        <div className="space-y-1">
          <dt className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {t("Availability Zone")}
          </dt>
          <dd>
            <Badge variant="secondary" className="font-mono text-xs">
              <bdi dir="ltr">{resolvedZone}</bdi>
            </Badge>
          </dd>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <dt className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {t("Amazon Resource Name (ARN)")}
          </dt>
          <dd>
            <Identifier value={bucketArn} />
          </dd>
        </div>
        <div className="space-y-1">
          <dt className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {t("Storage Class & Redundancy")}
          </dt>
          <dd className="font-mono text-xs">EXPRESS_ONEZONE · SingleAvailabilityZone</dd>
        </div>
        <div className="space-y-1">
          <dt className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {t("Account & Region")}
          </dt>
          <dd className="font-mono text-xs">
            <bdi dir="ltr">{`${capabilities.accountId || DEFAULT_RUSTFS_ACCOUNT_ID} · ${region || "us-east-1"}`}</bdi>
          </dd>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <dt className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {t("Bound Storage Pools")}
          </dt>
          <dd className="font-mono text-xs">
            {zonePools && zonePools.poolIds.length > 0 ? zonePools.poolIds.join(", ") : t("Dynamic AZ pool binding")}
          </dd>
        </div>
      </dl>

      <div className="flex flex-col justify-between gap-4 border border-destructive/40 bg-destructive/5 p-4 sm:flex-row sm:items-center">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-destructive">{t("Delete Directory Bucket")}</h3>
          <p className="text-xs text-muted-foreground">
            {t(
              "The directory bucket must be empty (including in-progress multipart uploads) and have all attached directory access points deleted first.",
            )}
          </p>
        </div>
        <Button variant="destructive" className={cn(DANGER_BUTTON_CLASS)} onClick={() => setConfirmOpen(true)}>
          <RiDeleteBin5Line className="size-4" aria-hidden />
          {t("Delete Bucket")}
        </Button>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => !deleting && setConfirmOpen(open)}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete Directory Bucket")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Permanently delete this directory bucket and invalidate all sessions bound to its instance ID?")}{" "}
              <span className="mt-1 block break-all font-mono">
                <bdi dir="ltr">{bucketName}</bdi>
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="outline" disabled={deleting}>
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className={cn(DANGER_BUTTON_CLASS)}
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault()
                void handleDeleteBucket()
              }}
            >
              {deleting ? <Spinner className="size-4" /> : null}
              {t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
