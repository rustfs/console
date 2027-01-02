"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { KmsKeyImpactCompleteness, KmsKeyImpactReport, KmsKeyImpactScope, KmsKeyReferenceKind } from "@/types/kms"

interface KeyImpactState {
  impact: KmsKeyImpactReport | null
  loading: boolean
  error: string | null
}

interface KeyImpactReportProps extends KeyImpactState {
  onRetry?: () => void
  hideTitle?: boolean
}

const SCOPE_LABELS: Record<KmsKeyImpactScope, string> = {
  "bucket-default-encryption": "Bucket default encryption",
  "service-default-key": "Service default key",
  "object-envelopes": "Object envelopes",
  "in-progress-multipart-uploads": "In-progress multipart uploads",
}

const KIND_LABELS: Record<KmsKeyReferenceKind, string> = {
  "bucket-default-encryption": "Bucket default encryption",
  "service-default-key": "Service default key",
  "unreadable-source": "Unreadable source",
  "unreadable-resource": "Unreadable resource",
}

function completenessLabel(completeness: KmsKeyImpactCompleteness): string {
  if (completeness === "exact") return "Exact"
  if (completeness === "observed-only") return "Observed only"
  return "Unavailable"
}

function completenessDescription(completeness: KmsKeyImpactCompleteness): string {
  if (completeness === "exact") {
    return "Every source listed as scanned was read completely. Object-level references are not scanned."
  }
  if (completeness === "observed-only") {
    return "This report lists only what was observed. Absence of a reference is not evidence that the key is unused."
  }
  return "At least one scanned source could not be read. Treat this report as incomplete."
}

function scopeLabel(scope: KmsKeyImpactScope | string): string {
  return SCOPE_LABELS[scope as KmsKeyImpactScope] ?? scope
}

function referenceKindLabel(kind: KmsKeyReferenceKind | string): string {
  return KIND_LABELS[kind as KmsKeyReferenceKind] ?? kind
}

export function KeyImpactReport({ impact, loading, error, onRetry, hideTitle = false }: KeyImpactReportProps) {
  const { t } = useTranslation()

  if (loading) {
    return (
      <div role="status" className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
        <Spinner className="size-4" />
        {t("Checking configuration references…")}
      </div>
    )
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{t("Failed to load configuration impact")}</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onRetry}>
            {t("Retry")}
          </Button>
        ) : null}
      </Alert>
    )
  }

  if (!impact) return null

  const completeness = impact.completeness
  const completenessBadgeVariant =
    completeness === "unavailable" ? "destructive" : completeness === "exact" ? "secondary" : "outline"

  return (
    <section className="space-y-3" aria-label={t("Configuration Impact")}>
      <div className="flex flex-wrap items-center gap-2">
        {hideTitle ? null : <h3 className="text-sm font-medium">{t("Configuration Impact")}</h3>}
        <Badge variant={completenessBadgeVariant}>{t(completenessLabel(completeness))}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">{t(completenessDescription(completeness))}</p>

      {impact.references.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("No configuration references found in the scanned sources.")}
        </p>
      ) : (
        <ul className="space-y-2">
          {impact.references.map((reference, index) => (
            <li key={`${reference.kind}-${reference.id}-${index}`} className="border-s-2 border-muted ps-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant="outline">{t(referenceKindLabel(reference.kind))}</Badge>
                <span className="break-all font-medium" dir="ltr">
                  {reference.id}
                </span>
              </div>
              {reference.detail ? (
                <p className="mt-1 break-words text-xs text-muted-foreground">{reference.detail}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <dl className="grid gap-2 text-xs sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">{t("Scanned sources")}</dt>
          <dd className="break-words">
            {impact.coverage.scanned.length > 0
              ? impact.coverage.scanned.map((scope) => t(scopeLabel(scope))).join(", ")
              : t("None")}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("Not scanned")}</dt>
          <dd className="break-words">
            {impact.coverage.not_scanned.length > 0
              ? impact.coverage.not_scanned.map((scope) => t(scopeLabel(scope))).join(", ")
              : t("None")}
          </dd>
        </div>
      </dl>

      <p className="text-xs text-muted-foreground">
        {t(
          "This report covers configuration references only. An empty or incomplete report never proves a key is unused.",
        )}
      </p>
    </section>
  )
}
