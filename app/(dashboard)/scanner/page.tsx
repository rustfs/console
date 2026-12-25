"use client"

import { RiRefreshLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { ScannerCheckpointStatus } from "@/components/scanner/checkpoint-status"
import { ScannerProgressOverview } from "@/components/scanner/progress-overview"
import { ScannerSpeedControls } from "@/components/scanner/speed-controls"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useScannerData } from "@/hooks/use-scanner"
import { scannerDisabledReasonText, scannerErrorMessage } from "@/lib/scanner"
import { cn } from "@/lib/utils"
import { StatusTime } from "../_components/performance-summary-cards"

function LoadingCard() {
  const { t } = useTranslation()
  return (
    <p role="status" className="flex items-center gap-3 border bg-card p-4 text-sm text-muted-foreground">
      <Spinner className="size-4 motion-reduce:animate-none" aria-hidden />
      {t("Loading…")}
    </p>
  )
}

export default function ScannerPage() {
  const { t } = useTranslation()
  const {
    progress,
    config,
    loading,
    refreshing,
    configLoading,
    saving,
    progressError,
    configError,
    progressUnavailable,
    configUnavailable,
    lastUpdatedAt,
    refetch,
    reloadConfig,
    saveConfig,
  } = useScannerData()

  const refreshAction = (
    <div className="flex flex-wrap items-center gap-3">
      {lastUpdatedAt ? (
        <span className="text-xs text-muted-foreground">
          {t("Last refreshed")} · <StatusTime value={lastUpdatedAt.toISOString()} />
        </span>
      ) : null}
      <Button
        type="button"
        variant="outline"
        className="min-h-11 sm:min-h-0"
        onClick={() => void refetch()}
        disabled={refreshing || saving}
      >
        <RiRefreshLine
          aria-hidden
          className={cn("me-2 size-4", refreshing && "animate-spin motion-reduce:animate-none")}
        />
        {refreshing ? t("Refreshing…") : t("Refresh")}
      </Button>
    </div>
  )

  if (loading && !progress && !config) {
    return (
      <Page>
        <PageHeader>
          <h1 className="text-2xl font-bold">{t("Scanner")}</h1>
        </PageHeader>
        <div className="flex min-h-64 items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
          <Spinner className="size-6 motion-reduce:animate-none" aria-hidden />
          <span>{t("Loading…")}</span>
        </div>
      </Page>
    )
  }

  return (
    <Page className="@container gap-5">
      <PageHeader
        description={t("Monitor background scanner progress and adjust scanning speed without restarting RustFS.")}
        actions={refreshAction}
      >
        <h1 className="text-2xl font-bold">{t("Scanner")}</h1>
      </PageHeader>

      <div className="space-y-5" aria-busy={refreshing || configLoading}>
        {progress ? (
          <>
            {progressError ? (
              <Alert role="status">
                <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {scannerErrorMessage(progressError, t)} ·{" "}
                    {t("Showing last known scanner progress. Refresh to try again.")}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 sm:min-h-0"
                    onClick={() => void refetch()}
                    disabled={refreshing || saving}
                  >
                    <RiRefreshLine
                      aria-hidden
                      className={cn("me-2 size-4", refreshing && "animate-spin motion-reduce:animate-none")}
                    />
                    {t("Retry")}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            {!progress.enabled ? (
              <Alert role="status">
                <AlertTitle>{t("Scanner disabled")}</AlertTitle>
                <AlertDescription>{scannerDisabledReasonText(progress.disabledReason, t)}</AlertDescription>
              </Alert>
            ) : null}
            <ScannerProgressOverview progress={progress} />
          </>
        ) : loading ? (
          <LoadingCard />
        ) : progressError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>{t("Unable to load scanner progress")}</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>
                {progressUnavailable
                  ? t("Scanner progress is unavailable on this server.")
                  : scannerErrorMessage(progressError, t)}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 sm:min-h-0"
                onClick={() => void refetch()}
                disabled={refreshing || saving}
              >
                <RiRefreshLine
                  aria-hidden
                  className={cn("me-2 size-4", refreshing && "animate-spin motion-reduce:animate-none")}
                />
                {t("Retry")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid items-start gap-5 @min-[64rem]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            {config ? (
              <>
                {configError ? (
                  <Alert role="status">
                    <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                      <span>
                        {scannerErrorMessage(configError, t)} · {t("Showing last known scanner settings.")}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11 sm:min-h-0"
                        onClick={() => void reloadConfig()}
                        disabled={refreshing || saving || configLoading}
                      >
                        <RiRefreshLine
                          aria-hidden
                          className={cn("me-2 size-4", configLoading && "animate-spin motion-reduce:animate-none")}
                        />
                        {t("Retry")}
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : null}
                <ScannerSpeedControls
                  config={config}
                  saving={saving}
                  stale={Boolean(configError)}
                  onSave={saveConfig}
                />
              </>
            ) : loading ? (
              <LoadingCard />
            ) : configError ? (
              <Alert variant="destructive" role="alert">
                <AlertTitle>{t("Unable to load scanner speed controls")}</AlertTitle>
                <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {configUnavailable
                      ? t("Scanner speed controls are unavailable on this server.")
                      : scannerErrorMessage(configError, t)}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 sm:min-h-0"
                    onClick={() => void reloadConfig()}
                    disabled={refreshing || saving || configLoading}
                  >
                    <RiRefreshLine
                      aria-hidden
                      className={cn("me-2 size-4", configLoading && "animate-spin motion-reduce:animate-none")}
                    />
                    {t("Retry")}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
          </div>

          <div className="min-w-0 space-y-5">
            {progress ? (
              <ScannerCheckpointStatus checkpoint={progress.checkpoint} />
            ) : loading ? (
              <LoadingCard />
            ) : (
              <ScannerCheckpointStatus checkpoint={undefined} />
            )}
          </div>
        </div>
      </div>
    </Page>
  )
}
