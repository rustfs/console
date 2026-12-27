"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { useState, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import {
  RiDownload2Line,
  RiUpload2Line,
  RiCloseLine,
  RiUserLine,
  RiGroupLine,
  RiShieldCheckLine,
  RiKeyLine,
  RiInformationLine,
} from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { UploadZone } from "@/components/upload-zone"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { useImportExport } from "@/hooks/use-import-export"
import type { ImportReport } from "@/lib/iam-import"
import type { IamImportCounts, IamImportPreview } from "@/lib/admin-iam-archive"
import { useMessage } from "@/lib/feedback/message"

function ImportResults({ report }: { report: ImportReport }) {
  const { t } = useTranslation()
  const sections = [
    [t("Failed"), report.failed],
    [t("Skipped"), report.skipped],
    [t("Added"), report.added],
    [t("Removed"), report.removed],
  ] as const
  return (
    <section className="space-y-2 border-t pt-4" aria-live="polite">
      <h2 className="text-sm font-semibold">
        {report.failed.length || report.skipped.length
          ? t("Review the incomplete IAM import")
          : t("IAM import results")}
      </h2>
      {sections.map(([label, groups]) => {
        const count = groups.reduce((n, group) => n + group.names.length, 0)
        return count === 0 ? (
          <p key={label} className="text-sm text-muted-foreground">
            {label} (0)
          </p>
        ) : (
          <details key={label} open={groups === report.failed}>
            <summary className="cursor-pointer text-sm font-medium">
              {label} ({count})
            </summary>
            <dl className="mt-2 grid max-h-56 gap-2 overflow-y-auto bg-muted/40 p-3 text-sm">
              {groups.map(({ kind, names }) => (
                <div key={kind}>
                  <dt className="text-muted-foreground">{t(kind)}</dt>
                  <dd className="break-all">{names.join(", ")}</dd>
                </div>
              ))}
            </dl>
          </details>
        )
      })}
    </section>
  )
}

function ImportSummary({ counts, preview }: { counts: IamImportCounts; preview: boolean }) {
  const { t } = useTranslation()
  return (
    <section className="space-y-2 border-t pt-4" aria-live="polite">
      <h2 className="text-sm font-semibold">
        {preview
          ? t("Preview")
          : counts.failed || counts.skipped || counts.unconfirmed
            ? t("Review the incomplete IAM import")
            : t("IAM import results")}
      </h2>
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        {[
          [preview ? t("Validated") : t("Applied"), preview ? counts.skipped : counts.applied],
          ...(!preview ? [[t("Skipped"), counts.skipped]] : []),
          [t("Failed Status"), counts.failed],
          [t("Unconfirmed"), counts.unconfirmed],
        ].map(([label, count]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      {preview && (counts.failed > 0 || counts.unconfirmed > 0) && (
        <p className="text-sm text-destructive">{t("Validation failed")}</p>
      )}
    </section>
  )
}

export default function ImportExportPage() {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:ExportIAM" }, { action: "admin:ImportIAM" }])
  const canExport = canAction("admin:ExportIAM")
  const canImport = canAction("admin:ImportIAM")
  const { isLoading, exportIamConfig, importIamConfig, previewIamConfig, importPending, importUnavailable } =
    useImportExport(canImport)

  const [activeTab, setActiveTab] = useState<"export" | "import">("export")
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [uploadError, setUploadError] = useState<"type" | "size" | null>(null)
  const [pendingOperation, setPendingOperation] = useState<"export" | "import" | null>(null)
  const [report, setReport] = useState<ImportReport | null>()
  const [stage, setStage] = useState<{ prepare: typeof previewIamConfig; result: IamImportPreview }>()
  const [summary, setSummary] = useState<IamImportCounts>()
  const preview = stage && stage.prepare === previewIamConfig ? stage.result : undefined
  const importBlocked = importPending || importUnavailable || (stage !== undefined && !preview?.apply)
  const operationLock = useRef(false)
  const isBusy = isLoading || pendingOperation !== null
  const isExporting = pendingOperation === "export"
  const isImporting = pendingOperation === "import"

  const tabs = useMemo(
    () => [
      { key: "export" as const, label: t("Export") },
      { key: "import" as const, label: t("Import") },
    ],
    [t],
  )

  const exportHighlights = useMemo(
    () => [
      { label: "Users", icon: RiUserLine },
      { label: "User Groups", icon: RiGroupLine },
      {
        label: "IAM Policies",
        icon: RiShieldCheckLine,
      },
      { label: "AK/SK", icon: RiKeyLine },
    ],
    [],
  )

  const MAX_SIZE = 10 * 1024 * 1024
  const zipLimitHint = t("Only ZIP files are supported, and file size should not exceed {size}", {
    size: formatBytes(MAX_SIZE),
  })

  const resetSelectedFile = () => {
    setSelectedFile(null)
    setStage(undefined)
    setUploadError(null)
  }

  const clearSelectedFile = () => {
    if (operationLock.current || isLoading) return
    resetSelectedFile()
  }

  const validateFile = (file: File | null) => {
    if (!file) return false
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setUploadError("type")
      return false
    }
    if (file.size > MAX_SIZE) {
      setUploadError("size")
      return false
    }
    setUploadError(null)
    return true
  }

  const handleFileSelect = (file: File | null) => {
    if (operationLock.current || isLoading) return
    if (!file) {
      clearSelectedFile()
      return
    }
    setReport(undefined)
    setStage(undefined)
    setSummary(undefined)
    if (validateFile(file)) {
      setSelectedFile(file)
    } else {
      setSelectedFile(null)
    }
  }

  const handleExportIam = async () => {
    if (operationLock.current || isLoading) return
    operationLock.current = true
    setPendingOperation("export")
    try {
      if (!(await checkAction("admin:ExportIAM"))) {
        message.error(t("Access Denied"))
        return
      }
      await exportIamConfig()
    } finally {
      operationLock.current = false
      setPendingOperation(null)
    }
  }

  const handleImportIam = async () => {
    if (operationLock.current || isLoading || !selectedFile || importBlocked) return
    const file = selectedFile
    operationLock.current = true
    setPendingOperation("import")
    try {
      if (!(await checkAction("admin:ImportIAM"))) {
        setStage(undefined)
        message.error(t("Access Denied"))
        return
      }
      if (previewIamConfig) {
        if (!preview?.apply) {
          setStage({ prepare: previewIamConfig, result: await previewIamConfig(file) })
          return
        }
        resetSelectedFile()
        const counts = await preview.apply()
        setSummary(counts)
        if (!counts.skipped && !counts.failed && !counts.unconfirmed) message.success(t("Import Success"))
        return
      }
      const result = await importIamConfig(file)
      setReport(result ?? null)
      if (result && !result.failed.length && !result.skipped.length) message.success(t("Import Success"))
      resetSelectedFile()
    } catch {
      if (preview?.apply) setReport(null)
      else if (previewIamConfig) message.error(t("Failed to import IAM configuration"))
    } finally {
      operationLock.current = false
      setPendingOperation(null)
    }
  }

  return (
    <Page>
      <PageHeader>
        <h1 className="text-2xl font-bold">{t("Import/Export")}</h1>
      </PageHeader>

      <div className="flex flex-col gap-6" aria-busy={isBusy}>
        <TabsPrimitive.Root
          orientation="vertical"
          data-slot="tabs"
          value={canImport && !canExport ? "import" : canExport && !canImport ? "export" : activeTab}
          onValueChange={(v) => {
            if (!operationLock.current && !isLoading) setActiveTab(v as "export" | "import")
          }}
          className="grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)]"
        >
          <TabsList className="h-auto w-full flex-col items-stretch justify-start bg-transparent p-0">
            {tabs.map((tab) => (
              <TabsTrigger
                key={tab.key}
                value={tab.key}
                disabled={isBusy || (tab.key === "export" ? !canExport : !canImport)}
                className="min-h-11 justify-start border-s-2 border-transparent px-4 capitalize data-active:border-brand data-active:bg-selection"
              >
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="export" className="mt-0">
            <Card className="configuration-panel">
              <CardHeader className="space-y-1">
                <CardTitle>{t("IAM Configuration Export")}</CardTitle>
                <CardDescription>
                  {t("Export all IAM configurations including users, groups, policies, and access keys in a ZIP file.")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="grid gap-4 sm:grid-cols-2">
                  {exportHighlights.map((item) => (
                    <div key={item.label} className="flex items-center gap-3 border-b py-3">
                      <item.icon className="size-5 text-muted-foreground" aria-hidden />
                      <span className="text-sm font-medium text-foreground">{t(item.label)}</span>
                    </div>
                  ))}
                </div>

                <Alert>
                  <RiInformationLine className="size-4" aria-hidden />
                  <AlertTitle>{t("Notice")}</AlertTitle>
                  <AlertDescription>
                    {t("This ZIP contains user and service account secrets. Store it securely and restrict access.")}
                  </AlertDescription>
                </Alert>
              </CardContent>
              <CardFooter className="flex flex-col items-stretch gap-3 text-start sm:flex-row sm:items-center sm:justify-between">
                <div className="text-sm text-muted-foreground">
                  {t("Download complete IAM configuration as ZIP file")}
                </div>
                <Button
                  variant="default"
                  size="lg"
                  className="w-full sm:w-auto"
                  disabled={!canExport || isBusy}
                  onClick={handleExportIam}
                >
                  <RiDownload2Line className="size-4" aria-hidden />
                  <span>{isExporting ? t("Exporting…") : t("Export Now")}</span>
                </Button>
              </CardFooter>
            </Card>
          </TabsContent>

          <TabsContent value="import" className="mt-0">
            <Card className="configuration-panel">
              <CardHeader className="space-y-1">
                <CardTitle>{t("IAM Configuration Import")}</CardTitle>
                <CardDescription>{t("Import IAM configurations from a previously exported ZIP file.")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">
                    {t("Import can replace existing identities and policies. Review the archive before continuing.")}
                  </p>
                  <UploadZone
                    accept=".zip"
                    disabled={!canImport || isBusy}
                    className="border-dashed"
                    onChange={handleFileSelect}
                  >
                    <p className="text-base font-medium">{t("Click or drag ZIP file to this area to upload")}</p>
                    <p className="text-sm text-muted-foreground">{zipLimitHint}</p>
                  </UploadZone>
                  {uploadError && (
                    <p className="text-sm text-destructive" role="alert">
                      {uploadError === "type"
                        ? zipLimitHint
                        : t("File size exceeds limit ({size})", { size: formatBytes(MAX_SIZE) })}
                    </p>
                  )}

                  {canImport && report === null && (
                    <p role="alert" className="text-sm text-destructive">
                      {t("Import results could not be confirmed. Check the current IAM configuration before retrying.")}
                    </p>
                  )}
                  {canImport && report && <ImportResults report={report} />}
                  {canImport && importUnavailable && (
                    <p role="alert" className="text-sm text-destructive">
                      {t("Failed to import IAM configuration")}
                    </p>
                  )}
                  {canImport && preview && <ImportSummary counts={preview.counts} preview />}
                  {canImport && summary && <ImportSummary counts={summary} preview={false} />}
                  {canImport && selectedFile && (
                    <div className="flex items-start justify-between gap-3 bg-muted/30 p-4">
                      <div className="min-w-0 flex-1">
                        <p className="break-all text-sm font-medium text-foreground">{selectedFile.name}</p>
                        <p className="text-xs text-muted-foreground">{formatBytes(selectedFile.size)}</p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="shrink-0 text-destructive"
                        aria-label={t("Remove")}
                        onClick={clearSelectedFile}
                        disabled={isBusy}
                      >
                        <RiCloseLine className="size-4" aria-hidden />
                      </Button>
                    </div>
                  )}
                </div>
              </CardContent>
              <CardFooter className="flex flex-col items-stretch gap-3 text-start sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1 break-all text-sm text-muted-foreground">
                  {selectedFile
                    ? t("Ready to import: {filename}", {
                        filename: selectedFile.name,
                      })
                    : t("Please select a ZIP file to import")}
                </div>
                <Button
                  variant="default"
                  size="lg"
                  className="w-full sm:w-auto"
                  disabled={!canImport || isBusy || !selectedFile || importBlocked}
                  onClick={handleImportIam}
                >
                  <RiUpload2Line className="size-4" aria-hidden />
                  <span>
                    {isImporting
                      ? t("Importing…")
                      : previewIamConfig && !preview?.apply
                        ? t("Preview")
                        : t("Import Now")}
                  </span>
                </Button>
              </CardFooter>
            </Card>
          </TabsContent>
        </TabsPrimitive.Root>
      </div>
    </Page>
  )
}
