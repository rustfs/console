"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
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
  type ModuleReloadState,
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
    etag: storageUnitEtag,
    canUpdate: canUpdateStorageUnits,
    status: storageUnitsStatus,
    saving: savingStorageUnits,
    refresh: refreshStorageUnits,
    save: saveStorageUnits,
  } = useStorageUnitSystem()
  const { canAction, checkAction } = usePermissions()
  const canReadModuleSwitches = canAction("admin:ServerInfo")
  const [convergenceWarning, setConvergenceWarning] = useState<ModuleReloadState | null>(null)
  const pendingSwitches = useRef<{ owner: typeof getModuleSwitches; values: Partial<ModuleSwitchPayload> } | null>(null)

  const [snapshot, setSnapshot] = useState<ModuleSwitchSnapshot | null>(null)
  const [switchRequests] = useState(createLatestRequestGate)
  const canEditSwitches =
    canReadModuleSwitches &&
    !!snapshot &&
    (snapshot.v5
      ? snapshot.v5.canSave === true && (snapshot.v5.notify.canUpdate || snapshot.v5.audit.canUpdate)
      : canAction("admin:ConfigUpdate"))
  const moduleUpdateDenied = snapshot?.v5
    ? snapshot.v5.notify.reason === "PERMISSION_DENIED" || snapshot.v5.audit.reason === "PERMISSION_DENIED"
    : !!snapshot && !canEditSwitches
  const [formValues, setFormValues] = useState<ModuleSwitchPayload>({
    notify_enabled: false,
    audit_enabled: false,
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [storageUnitsDraft, setStorageUnitsDraft] = useState<{
    owner: typeof saveStorageUnits
    baseline: StorageUnitSystem
    mode: StorageUnitSystem
  } | null>(null)
  const [loadError, setLoadError] = useState<{ title: string; description: string } | null>(null)
  const [versionSnapshot, setVersionSnapshot] = useState<VersionCheckSnapshot | null>(null)
  const [fallbackCurrentVersion, setFallbackCurrentVersion] = useState<string | null>(null)
  const [versionLoading, setVersionLoading] = useState(true)

  const applySnapshot = useCallback(
    (next: ModuleSwitchSnapshot) => {
      const pending = pendingSwitches.current
      const draft = pending?.owner === getModuleSwitches && next.v5?.canSave ? pending.values : undefined
      pendingSwitches.current = null
      setSnapshot(next)
      setFormValues({
        notify_enabled: (next.v5?.notify.canUpdate ? draft?.notify_enabled : undefined) ?? next.notify_enabled,
        audit_enabled: (next.v5?.audit.canUpdate ? draft?.audit_enabled : undefined) ?? next.audit_enabled,
      })
    },
    [getModuleSwitches],
  )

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
      pendingSwitches.current = null
      setConvergenceWarning(null)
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
      setLoadError({ title: t("Failed to load module switches"), description })
      message.error(description)
    } finally {
      if (switchRequests.isCurrent(request)) setLoading(false)
    }
  }, [applySnapshot, canReadModuleSwitches, getModuleSwitches, message, switchRequests, t])

  const handleSync = useCallback(async () => {
    await Promise.all([loadSwitches(), loadVersionInfo(), refreshStorageUnits()])
  }, [loadSwitches, loadVersionInfo, refreshStorageUnits])

  // The storage-unit provider already loads and refreshes the session-wide snapshot.
  useEffect(() => {
    void loadVersionInfo()
  }, [loadVersionInfo])

  useEffect(() => {
    void loadSwitches()
    return () => {
      switchRequests.invalidate()
      pendingSwitches.current = null
    }
  }, [loadSwitches, switchRequests])

  const hasEnvManagedSwitch = snapshot
    ? isEnvManagedSource(snapshot.notify_source) || isEnvManagedSource(snapshot.audit_source)
    : false

  const moduleSwitchesDirty = useMemo(() => {
    if (!snapshot) return false
    return formValues.notify_enabled !== snapshot.notify_enabled || formValues.audit_enabled !== snapshot.audit_enabled
  }, [formValues, snapshot])
  const storageUnitsEditable = storageUnitsStatus === "ready" && canUpdateStorageUnits
  const selectedStorageUnits =
    storageUnitsEditable &&
    storageUnitsDraft?.owner === saveStorageUnits &&
    storageUnitsDraft.baseline === storageUnitMode
      ? storageUnitsDraft.mode
      : storageUnitMode
  const canSaveStorageUnits = storageUnitsEditable && selectedStorageUnits !== storageUnitMode
  const canSaveModuleSwitches = canEditSwitches && Boolean(snapshot) && !loadError && !loading && moduleSwitchesDirty
  const isSaving = saving || savingStorageUnits

  const updateSwitch = (moduleName: ModuleSwitchName, checked: boolean) => {
    if (
      !snapshot ||
      !canEditSwitches ||
      isEnvManagedSource(snapshot[`${moduleName}_source`]) ||
      (snapshot.v5 && !snapshot.v5[moduleName].canUpdate)
    )
      return

    setFormValues((current) => ({
      ...current,
      [`${moduleName}_enabled`]: checked,
    }))
  }

  const saveSwitches = async (request: number) => {
    if (!snapshot || !canSaveModuleSwitches) return
    try {
      if (!snapshot.v5 && !(await checkAction("admin:ConfigUpdate"))) {
        message.error(t("Access Denied"))
        return
      }
      if (!switchRequests.isCurrent(request)) return
      const saved = await saveModuleSwitches(snapshot, formValues)
      if (!switchRequests.isCurrent(request)) return
      if ("readDenied" in saved) {
        pendingSwitches.current = null
        setSnapshot(null)
        setFormValues({ notify_enabled: false, audit_enabled: false })
        setConvergenceWarning(null)
        setLoadError({
          title: t("Module switches saved"),
          description: t("You can no longer view the module switches. Refresh to check your access."),
        })
        return
      }
      applySnapshot(saved)
      const state = saved.v5?.reloadState
      if (state === "INCOMPLETE" || state === "UNKNOWN") {
        setConvergenceWarning(state)
        return
      }
      setConvergenceWarning(null)
      message.success(t("Module switches saved"))
    } catch (error) {
      if (!switchRequests.isCurrent(request)) return
      if (snapshot.v5) {
        const status = (error as { status?: number })?.status
        const values: Partial<ModuleSwitchPayload> = {}
        if (snapshot.notify_enabled !== formValues.notify_enabled) values.notify_enabled = formValues.notify_enabled
        if (snapshot.audit_enabled !== formValues.audit_enabled) values.audit_enabled = formValues.audit_enabled
        pendingSwitches.current = { owner: getModuleSwitches, values }
        setConvergenceWarning(null)
        setLoadError({
          title: t("Save Failed"),
          description:
            status === 409
              ? t("Configuration changed. Refresh and try again.")
              : status === 412
                ? t("Module switch is managed by environment variables")
                : status === 403
                  ? t("Access Denied")
                  : t("This operation may have taken effect. Refresh its status without submitting it again."),
        })
        return
      }
      const description = (error as Error).message || t("Save Failed")
      if (isModuleSwitchConvergenceError(error)) {
        setConvergenceWarning("INCOMPLETE")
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
    if (loading || isSaving || (!canSaveStorageUnits && !canSaveModuleSwitches)) return
    setSaving(true)
    const request = switchRequests.begin()
    try {
      // Save only the changed sections. Keep their writes and feedback independent.
      if (canSaveStorageUnits) {
        try {
          await saveStorageUnits(selectedStorageUnits)
          if (!switchRequests.isCurrent(request)) return
          setStorageUnitsDraft(null)
          message.success(t("Storage units saved"))
        } catch (error) {
          if (!switchRequests.isCurrent(request)) return
          const status = (error as { status?: number })?.status
          message.error(
            status === 409
              ? t("Configuration changed. Refresh and try again.")
              : storageUnitEtag && (!status || status >= 500)
                ? t("This operation may have taken effect. Refresh its status without submitting it again.")
                : t("Failed to save storage units"),
          )
          void refreshStorageUnits()
        }
      }
      if (canSaveModuleSwitches) await saveSwitches(request)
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
              {convergenceWarning === "UNKNOWN"
                ? t("It is unknown whether all nodes applied the saved settings.")
                : t(
                    "Some nodes could not apply the saved settings. Check the module status on those nodes before retrying.",
                  )}
            </AlertDescription>
          </Alert>
        )}
        {loadError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>{loadError.title}</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{loadError.description}</span>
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
              const canUpdateModuleSwitches = canEditSwitches && (!snapshot?.v5 || snapshot.v5[item.name].canUpdate)
              const effective = snapshot?.v5 ? snapshot[`${item.name}_enabled`] : item.checked
              return (
                <Field key={item.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 py-6">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <FieldLabel htmlFor={`${item.name}-module-switch`} className="text-sm font-medium">
                        {item.label}
                      </FieldLabel>
                      <Badge variant={effective ? "default" : "secondary"}>
                        {effective ? t("Enabled") : t("Disabled")}
                      </Badge>
                      <Badge variant={isEnvManaged ? "destructive" : "outline"}>{getSourceLabel(item.source, t)}</Badge>
                      {snapshot?.v5 && !canUpdateModuleSwitches && <Badge variant="outline">{t("Read-only")}</Badge>}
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
            onChange={(mode) => setStorageUnitsDraft({ owner: saveStorageUnits, baseline: storageUnitMode, mode })}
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
          {canEditSwitches || storageUnitsEditable ? (
            <Button
              type="button"
              onClick={handleSave}
              disabled={loading || isSaving || (!canSaveModuleSwitches && !canSaveStorageUnits)}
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
