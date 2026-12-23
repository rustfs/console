"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiExternalLinkLine, RiRefreshLine, RiSave3Line } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { StorageUnitsSetting } from "@/components/settings/storage-units-setting"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { useModuleSwitches } from "@/hooks/use-module-switches"
import { usePermissions } from "@/hooks/use-permissions"
import { useStorageUnitSystem } from "@/contexts/storage-unit-context"
import { useVersionCheck } from "@/hooks/use-version-check"
import { configManager } from "@/lib/config"
import { createLatestRequestGate } from "@/lib/bucket-configuration"
import {
  getModuleSwitchEnvKey,
  isEnvManagedSource,
  isModuleSwitchEnvConflictError,
  isModuleSwitchConvergenceError,
  type ModuleSwitchName,
  type ModuleSwitchPayload,
  type ModuleSwitchSnapshot,
  type ModuleSwitchSource,
} from "@/lib/module-switches"
import { useMessage } from "@/lib/feedback/message"
import type { StorageUnitSystem } from "@/lib/storage-units"
import {
  formatDisplayVersion,
  getUpgradeDocsUrl,
  getVersionCheckDisplayState,
  type VersionCheckSnapshot,
} from "@/lib/version-check"

function getSourceLabel(source: ModuleSwitchSource, t: (key: string) => string) {
  if (source === "env") return t("ENV")
  if (source === "console") return t("Console")
  if (source === "unknown") return t("Unknown")
  return t("Default")
}

export default function SettingsPage() {
  const { t, i18n } = useTranslation()
  const message = useMessage()
  const { getModuleSwitches, saveModuleSwitches } = useModuleSwitches()
  const { getVersionCheck } = useVersionCheck()
  const {
    mode: storageUnitMode,
    canUpdate: canUpdateStorageUnits,
    status: storageUnitsStatus,
    saving: savingStorageUnits,
    refresh: refreshStorageUnits,
    save: saveStorageUnits,
  } = useStorageUnitSystem()
  const { canAction, checkAction } = usePermissions()
  const canReadModuleSwitches = canAction("admin:ServerInfo")
  const [convergenceWarning, setConvergenceWarning] = useState(false)

  const [snapshot, setSnapshot] = useState<ModuleSwitchSnapshot | null>(null)
  const [switchRequests] = useState(createLatestRequestGate)
  const canUpdateModuleSwitches = canReadModuleSwitches && !!snapshot && !snapshot.v5 && canAction("admin:ConfigUpdate")
  const moduleUpdateDenied = snapshot?.v5
    ? snapshot.v5.notify.reason === "PERMISSION_DENIED" || snapshot.v5.audit.reason === "PERMISSION_DENIED"
    : !!snapshot && !canUpdateModuleSwitches
  const [formValues, setFormValues] = useState<ModuleSwitchPayload>({
    notify_enabled: false,
    audit_enabled: false,
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [storageUnitsDraft, setStorageUnitsDraft] = useState<{
    baseline: StorageUnitSystem
    mode: StorageUnitSystem
  } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [versionSnapshot, setVersionSnapshot] = useState<VersionCheckSnapshot | null>(null)
  const [fallbackCurrentVersion, setFallbackCurrentVersion] = useState<string | null>(null)
  const [versionLoading, setVersionLoading] = useState(true)

  const applySnapshot = useCallback((nextSnapshot: ModuleSwitchSnapshot) => {
    setSnapshot(nextSnapshot)
    setFormValues({
      notify_enabled: nextSnapshot.notify_enabled,
      audit_enabled: nextSnapshot.audit_enabled,
    })
  }, [])

  const loadVersionInfo = useCallback(async () => {
    setVersionLoading(true)
    const [versionResult, configResult] = await Promise.allSettled([getVersionCheck(), configManager.loadConfig()])

    if (configResult.status === "fulfilled") {
      setFallbackCurrentVersion(configResult.value.release?.version ?? null)
    }

    if (versionResult.status === "fulfilled") {
      setVersionSnapshot(versionResult.value)
    } else {
      setVersionSnapshot(null)
    }

    setVersionLoading(false)
  }, [getVersionCheck])

  const loadSwitches = useCallback(async () => {
    const request = switchRequests.begin()
    if (!canReadModuleSwitches) {
      setSnapshot(null)
      setLoading(false)
      setLoadError(null)
      return
    }
    setLoading(true)
    setLoadError(null)
    try {
      const next = await getModuleSwitches()
      if (switchRequests.isCurrent(request)) applySnapshot(next)
    } catch (error) {
      if (!switchRequests.isCurrent(request)) return
      setSnapshot(null)
      const description = (error as Error).message || t("Failed to load module switches")
      setLoadError(description)
      message.error(description)
    } finally {
      if (switchRequests.isCurrent(request)) setLoading(false)
    }
  }, [applySnapshot, canReadModuleSwitches, getModuleSwitches, message, switchRequests, t])

  const handleSync = useCallback(async () => {
    await Promise.all([loadSwitches(), loadVersionInfo(), refreshStorageUnits()])
  }, [loadSwitches, loadVersionInfo, refreshStorageUnits])

  useEffect(() => {
    void handleSync()
    return switchRequests.invalidate
  }, [handleSync, switchRequests])

  const hasEnvManagedSwitch = snapshot
    ? isEnvManagedSource(snapshot.notify_source) || isEnvManagedSource(snapshot.audit_source)
    : false

  const moduleSwitchesDirty = useMemo(() => {
    if (!snapshot) return false
    return formValues.notify_enabled !== snapshot.notify_enabled || formValues.audit_enabled !== snapshot.audit_enabled
  }, [formValues, snapshot])
  const storageUnitsEditable = storageUnitsStatus === "ready" && canUpdateStorageUnits
  const selectedStorageUnits =
    storageUnitsEditable && storageUnitsDraft?.baseline === storageUnitMode ? storageUnitsDraft.mode : storageUnitMode
  const canSaveStorageUnits = storageUnitsEditable && selectedStorageUnits !== storageUnitMode
  const canSaveModuleSwitches =
    canUpdateModuleSwitches && Boolean(snapshot) && !loadError && !loading && moduleSwitchesDirty
  const isSaving = saving || savingStorageUnits

  const updateSwitch = (moduleName: ModuleSwitchName, checked: boolean) => {
    if (!snapshot || !canUpdateModuleSwitches || isEnvManagedSource(snapshot[`${moduleName}_source`])) return

    setFormValues((current) => ({
      ...current,
      [`${moduleName}_enabled`]: checked,
    }))
  }

  const saveSwitches = async () => {
    if (!snapshot || !canSaveModuleSwitches) return
    try {
      if (!(await checkAction("admin:ConfigUpdate"))) {
        message.error(t("Access Denied"))
        return
      }
      applySnapshot(await saveModuleSwitches(snapshot, formValues))
      setConvergenceWarning(false)
      message.success(t("Module switches saved"))
    } catch (error) {
      const description = (error as Error).message || t("Save Failed")
      if (isModuleSwitchConvergenceError(error)) {
        setConvergenceWarning(true)
        await loadSwitches()
      } else if (isModuleSwitchEnvConflictError(error)) {
        message.error(t("Module switch is managed by environment variables"), { description })
        await loadSwitches()
      } else {
        message.error(description)
      }
    }
  }

  const handleSave = async () => {
    if (isSaving || (!canSaveStorageUnits && !canSaveModuleSwitches)) return
    setSaving(true)
    try {
      // Save only the changed sections. Keep their writes and feedback independent.
      if (canSaveStorageUnits) {
        try {
          await saveStorageUnits(selectedStorageUnits)
          setStorageUnitsDraft(null)
          message.success(t("Storage units saved"))
        } catch {
          message.error(t("Failed to save storage units"))
          void refreshStorageUnits()
        }
      }
      if (canSaveModuleSwitches) await saveSwitches()
    } finally {
      setSaving(false)
    }
  }

  const switchItems = useMemo(
    () =>
      snapshot
        ? [
            {
              name: "notify" as const,
              label: t("Notify"),
              checked: formValues.notify_enabled,
              source: snapshot.notify_source,
              persisted: snapshot.persisted_notify_enabled,
            },
            {
              name: "audit" as const,
              label: t("Audit"),
              checked: formValues.audit_enabled,
              source: snapshot.audit_source,
              persisted: snapshot.persisted_audit_enabled,
            },
          ]
        : [],
    [formValues, snapshot, t],
  )

  const currentVersionLabel = formatDisplayVersion(versionSnapshot?.current_version ?? fallbackCurrentVersion)
  const latestVersionLabel = formatDisplayVersion(versionSnapshot?.latest_version)
  const versionDisplayState = getVersionCheckDisplayState(versionSnapshot, versionLoading)
  const upgradeDocsUrl = getUpgradeDocsUrl(i18n.resolvedLanguage ?? i18n.language)

  if (loading && !snapshot) {
    return (
      <Page>
        <PageHeader>
          <h1 className="text-2xl font-bold">{t("Settings")}</h1>
        </PageHeader>
        <div className="flex items-center justify-center py-24">
          <Spinner className="size-8 text-muted-foreground" />
        </div>
      </Page>
    )
  }

  return (
    <Page>
      <PageHeader
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={handleSync}
              disabled={loading || versionLoading || isSaving}
            >
              <RiRefreshLine className="me-2 size-4" aria-hidden />
              {t("Sync")}
            </Button>
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Settings")}</h1>
      </PageHeader>

      <div className="max-w-4xl space-y-4">
        {hasEnvManagedSwitch ? (
          <Alert>
            <AlertTitle>{t("Environment variables are controlling some switches")}</AlertTitle>
            <AlertDescription>
              {t("Update the deployment environment first before changing ENV-managed module switches.")}
            </AlertDescription>
          </Alert>
        ) : null}

        {moduleUpdateDenied ? (
          <Alert>
            {!storageUnitsEditable ? <AlertTitle>{t("Read-only settings")}</AlertTitle> : null}
            <AlertDescription>{t("You do not have permission to update module switches.")}</AlertDescription>
          </Alert>
        ) : null}

        {canReadModuleSwitches && convergenceWarning && (
          <Alert role="alert">
            <AlertTitle>{t("Module switches saved")}</AlertTitle>
            <AlertDescription>
              {t(
                "Some nodes could not apply the saved settings. Check the module status on those nodes before retrying.",
              )}
            </AlertDescription>
          </Alert>
        )}
        {loadError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>{t("Failed to load module switches")}</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{loadError}</span>
              <Button type="button" variant="outline" size="sm" onClick={loadSwitches} disabled={loading || isSaving}>
                <RiRefreshLine className="me-2 size-4" aria-hidden />
                {t("Sync")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="divide-y border-t">
          {canReadModuleSwitches &&
            switchItems.map((item) => {
              const isEnvManaged = isEnvManagedSource(item.source)
              return (
                <Field key={item.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 py-6">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <FieldLabel htmlFor={`${item.name}-module-switch`} className="text-sm font-medium">
                        {item.label}
                      </FieldLabel>
                      <Badge variant={item.checked ? "default" : "secondary"}>
                        {item.checked ? t("Enabled") : t("Disabled")}
                      </Badge>
                      <Badge variant={isEnvManaged ? "destructive" : "outline"}>{getSourceLabel(item.source, t)}</Badge>
                      {snapshot?.v5 && <Badge variant="outline">{t("Read-only")}</Badge>}
                    </div>
                    {snapshot?.v5 && (
                      <FieldDescription>
                        {t("Persisted Configuration")} ·{" "}
                        {item.persisted === undefined
                          ? t("Not configured")
                          : item.persisted
                            ? t("Enabled")
                            : t("Disabled")}
                      </FieldDescription>
                    )}
                    {isEnvManaged ? (
                      <FieldDescription>
                        {t("Controlled by {envKey}", { envKey: getModuleSwitchEnvKey(item.name) })}
                      </FieldDescription>
                    ) : null}
                  </div>
                  <FieldContent className="justify-self-end">
                    <Switch
                      id={`${item.name}-module-switch`}
                      checked={item.checked}
                      onCheckedChange={(checked) => updateSwitch(item.name, checked)}
                      disabled={!canUpdateModuleSwitches || isEnvManaged || Boolean(loadError) || loading || isSaving}
                    />
                  </FieldContent>
                </Field>
              )
            })}
          <StorageUnitsSetting
            selected={selectedStorageUnits}
            status={storageUnitsStatus}
            editable={storageUnitsEditable}
            disabled={isSaving}
            onChange={(mode) => setStorageUnitsDraft({ baseline: storageUnitMode, mode })}
          />
          <section
            aria-labelledby="version-check-heading"
            className="grid grid-cols-1 items-center gap-4 py-6 sm:grid-cols-[minmax(0,1fr)_auto]"
          >
            <div className="space-y-1.5">
              <h2 id="version-check-heading" className="text-sm font-medium">
                {t("Version Check")}
              </h2>
              <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-muted-foreground">
                <div className="flex items-center gap-2">
                  <dt>{t("Current Version")}</dt>
                  <dd className="font-mono text-foreground">{currentVersionLabel}</dd>
                </div>
                <div className="flex items-center gap-2">
                  <dt>{t("Latest Version")}</dt>
                  <dd className="font-mono text-foreground">{latestVersionLabel}</dd>
                </div>
              </dl>
            </div>
            <div className="sm:justify-self-end">
              {versionDisplayState === "loading" ? (
                <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner className="size-4" />
                  {t("Checking...")}
                </span>
              ) : null}
              {versionDisplayState === "up_to_date" ? <Badge variant="secondary">{t("latest")}</Badge> : null}
              {versionDisplayState === "update_available" ? (
                <a
                  href={upgradeDocsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  <span>{t("update available")}</span>
                  <RiExternalLinkLine className="size-4 shrink-0" aria-hidden />
                </a>
              ) : null}
              {versionDisplayState === "unavailable" ? <Badge variant="outline">{t("Unavailable")}</Badge> : null}
            </div>
          </section>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-5">
          {canUpdateModuleSwitches || storageUnitsEditable ? (
            <Button
              type="button"
              onClick={handleSave}
              disabled={isSaving || (!canSaveModuleSwitches && !canSaveStorageUnits)}
            >
              {isSaving ? <Spinner className="me-2 size-4" /> : <RiSave3Line className="me-2 size-4" aria-hidden />}
              {t("Save")}
            </Button>
          ) : null}
        </div>
      </div>
    </Page>
  )
}
