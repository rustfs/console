"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { ProviderList } from "@/components/oidc/provider-list"
import { OidcForm } from "@/components/oidc/form"
import { useOidcConfig } from "@/hooks/use-oidc-config"
import type { OidcPage as ProviderPage, ReadOidcPage } from "@/lib/oidc-directory"
import { usePermissions } from "@/hooks/use-permissions"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import {
  buildOidcSavePayload,
  buildOidcValidatePayload,
  cloneDefaultOidcFormValues,
  parseOidcList,
  providerToOidcFormValues,
  trimOrEmpty,
} from "@/lib/oidc-wire"
import type {
  OidcConfigProvider,
  OidcProviderFormErrors,
  OidcProviderFormValues,
  ValidateOidcConfigResponse,
} from "@/types/oidc"

function isAbsoluteHttpUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

function validateForm(
  values: OidcProviderFormValues,
  options: {
    requireProviderId: boolean
    requireClientSecret: boolean
  },
  t: (key: string) => string,
) {
  const errors: OidcProviderFormErrors = {}
  const providerId = trimOrEmpty(values.provider_id)
  const configUrl = trimOrEmpty(values.config_url)
  const clientId = trimOrEmpty(values.client_id)
  const clientSecret = trimOrEmpty(values.client_secret)
  const redirectUri = trimOrEmpty(values.redirect_uri)
  const scopes = parseOidcList(values.scopes)

  if (options.requireProviderId) {
    if (!providerId) {
      errors.provider_id = t("Provider ID is required")
    } else if (!/^[A-Za-z0-9_-]+$/.test(providerId)) {
      errors.provider_id = t("Provider ID may only contain letters, numbers, underscores, and hyphens")
    }
  }

  if (!configUrl) {
    errors.config_url = t("Configuration URL is required")
  } else if (!isAbsoluteHttpUrl(configUrl)) {
    errors.config_url = t("Configuration URL must be a valid HTTP or HTTPS URL")
  }

  if (!clientId) {
    errors.client_id = t("Client ID is required")
  }

  if (options.requireClientSecret && !clientSecret) {
    errors.client_secret = t("Client Secret is required")
  }

  if (scopes.length === 0 || !scopes.includes("openid")) {
    errors.scopes = t("Scopes must include openid")
  }

  if (!values.redirect_uri_dynamic) {
    if (!redirectUri) {
      errors.redirect_uri = t("Redirect URI is required when dynamic redirect is disabled")
    } else if (!isAbsoluteHttpUrl(redirectUri)) {
      errors.redirect_uri = t("Redirect URI must be an absolute HTTP or HTTPS URL")
    }
  }

  return errors
}

export default function OidcPage() {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { getOidcConfig, getOidcProviderForEdit, saveOidcConfig, deleteOidcConfig, validateOidcConfig } =
    useOidcConfig()
  const { canAction, checkAction } = usePermissions()
  const canRead = canAction("admin:ServerInfo")
  const canUpdateOidcProviders = canAction("admin:ConfigUpdate") && canAction("admin:ManageOpenIDConfig")
  const checkWrite = useCallback(
    async () => (await checkAction("admin:ConfigUpdate")) && (await checkAction("admin:ManageOpenIDConfig")),
    [checkAction],
  )

  const [providers, setProviders] = useState<OidcConfigProvider[]>([])
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null)
  const [formValues, setFormValues] = useState<OidcProviderFormValues>(cloneDefaultOidcFormValues)
  const [baselineValues, setBaselineValues] = useState<OidcProviderFormValues>(cloneDefaultOidcFormValues)
  const [formErrors, setFormErrors] = useState<OidcProviderFormErrors>({})
  const [validateResult, setValidateResult] = useState<ValidateOidcConfigResponse | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [validating, setValidating] = useState(false)
  const [restartRequired, setRestartRequired] = useState(false)
  const selectedProviderIdRef = useRef<string | null>(null)
  const request = useRef<AbortController | null>(null)
  const [directory, setDirectory] = useState<ProviderPage>()

  const selectedProvider = useMemo(
    () => providers.find((provider) => provider.provider_id === selectedProviderId) ?? null,
    [providers, selectedProviderId],
  )
  const isCreateMode = selectedProvider === null
  const isProviderReadOnly = selectedProvider?.editable === false || selectedProvider?.source === "env"
  const isReadOnly = !canUpdateOidcProviders || isProviderReadOnly || loading || loadError
  const isDirty = JSON.stringify(formValues) !== JSON.stringify(baselineValues)

  const applySelection = useCallback((providerId: string | null, nextProviders: OidcConfigProvider[]) => {
    const nextProvider = providerId
      ? (nextProviders.find((provider) => provider.provider_id === providerId) ?? null)
      : null
    const nextFormValues = nextProvider ? providerToOidcFormValues(nextProvider) : cloneDefaultOidcFormValues()
    const nextProviderId = nextProvider?.provider_id ?? null

    selectedProviderIdRef.current = nextProviderId
    setSelectedProviderId(nextProviderId)
    setFormValues(nextFormValues)
    setBaselineValues(nextFormValues)
    setFormErrors({})
    setValidateResult(null)
  }, [])

  const loadProviders = useCallback(
    async (preferredProviderId?: string | null, source: ReadOidcPage | OidcConfigProvider[] = getOidcConfig) => {
      request.current?.abort()
      const current = new AbortController()
      request.current = current
      setLoading(true)
      setLoadError(false)
      try {
        const response = typeof source === "function" ? await source(current.signal) : undefined
        if (current !== request.current) return
        const nextProviders = Array.isArray(source) ? source : (response?.providers ?? [])

        const preferred = preferredProviderId === undefined ? selectedProviderIdRef.current : preferredProviderId
        const candidateProviderId =
          preferredProviderId === null || nextProviders.some((provider) => provider.provider_id === preferred)
            ? preferred
            : (nextProviders[0]?.provider_id ?? null)

        const selected = nextProviders.find((row) => row.provider_id === candidateProviderId)
        const detail =
          selected?.editable && selected.source === "persisted" && canUpdateOidcProviders
            ? await getOidcProviderForEdit(selected)
            : undefined
        if (current !== request.current) return
        const rows = detail ? nextProviders.map((row) => (row === selected ? detail : row)) : nextProviders
        if (response) {
          setDirectory(response)
          setRestartRequired(Boolean(response.restart_required))
        }
        setProviders(rows)
        applySelection(candidateProviderId, rows)
      } catch (error) {
        if (current !== request.current) return
        message.error((error as Error).message || t("Failed to load OIDC providers"))
        setLoadError(true)
      } finally {
        if (current === request.current) setLoading(false)
      }
    },
    [applySelection, canUpdateOidcProviders, getOidcConfig, getOidcProviderForEdit, message, t],
  )

  useEffect(() => {
    if (canRead) void loadProviders()
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [canRead, loadProviders])

  useEffect(() => {
    if (!isDirty) return

    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }

    window.addEventListener("beforeunload", handler)
    return () => window.removeEventListener("beforeunload", handler)
  }, [isDirty])

  const confirmDiscardChanges = useCallback(
    (onConfirm: () => void) => {
      dialog.warning({
        title: t("Discard Changes"),
        content: t("You have unsaved OIDC changes. Do you want to discard them?"),
        positiveText: t("Discard"),
        negativeText: t("Cancel"),
        onPositiveClick: () => {
          onConfirm()
        },
      })
    },
    [dialog, t],
  )

  const pageAction = (read?: ReadOidcPage) => {
    if (!read) return
    const select = () => void loadProviders(undefined, read)
    return () => {
      if (isDirty) confirmDiscardChanges(select)
      else select()
    }
  }

  const requestSelection = useCallback(
    (providerId: string | null) => {
      if (loading || loadError || saving || validating) return
      if (providerId === null && !canUpdateOidcProviders) return

      const isSameSelection =
        (providerId === null && selectedProviderIdRef.current === null) || providerId === selectedProviderIdRef.current
      if (isSameSelection) return

      const select = () => void loadProviders(providerId, providers)
      if (isDirty) {
        confirmDiscardChanges(select)
        return
      }
      select()
    },
    [
      loadProviders,
      canUpdateOidcProviders,
      confirmDiscardChanges,
      isDirty,
      providers,
      loading,
      loadError,
      saving,
      validating,
    ],
  )

  const handleFieldChange = useCallback(
    <K extends keyof OidcProviderFormValues>(field: K, value: OidcProviderFormValues[K]) => {
      setFormValues((current) => ({ ...current, [field]: value }))
      setFormErrors((current) => {
        if (!current[field]) return current
        const next = { ...current }
        delete next[field]
        return next
      })
      setValidateResult(null)
    },
    [],
  )

  const handleSave = useCallback(async () => {
    if (!canUpdateOidcProviders) {
      message.warning(t("You do not have permission to update OIDC providers."))
      return
    }
    if (isProviderReadOnly) return

    try {
      const errors = validateForm(
        formValues,
        {
          requireProviderId: true,
          requireClientSecret:
            isCreateMode ||
            Boolean(
              selectedProvider?.conditionalActions?.update &&
              selectedProvider.client_secret_configured &&
              (formValues.config_url.trim() !== selectedProvider.config_url ||
                formValues.client_id.trim() !== selectedProvider.client_id ||
                formValues.issuer.trim() !== (selectedProvider.issuer ?? "")),
            ),
        },
        t,
      )

      if (Object.keys(errors).length > 0) {
        setFormErrors(errors)
        message.error(t("Please fix the form errors before saving"))
        return
      }

      setSaving(true)
      if (!(await checkWrite())) throw new Error(t("Access Denied"))
      const providerId = trimOrEmpty(formValues.provider_id)
      const response = await saveOidcConfig(providerId, buildOidcSavePayload(formValues), selectedProvider)

      message.success(response?.message || t("OIDC provider saved"), {
        description: t("Changes will take effect after RustFS restarts"),
      })
      setRestartRequired(Boolean(response?.restart_required))
      await loadProviders(providerId)
    } catch (error) {
      message.error((error as Error).message || t("Failed to save OIDC provider"))
    } finally {
      setSaving(false)
    }
  }, [
    canUpdateOidcProviders,
    formValues,
    isCreateMode,
    isProviderReadOnly,
    loadProviders,
    message,
    saveOidcConfig,
    selectedProvider,
    checkWrite,
    t,
  ])

  const handleValidate = useCallback(async () => {
    if (!isCreateMode) return
    if (!canUpdateOidcProviders) {
      message.warning(t("You do not have permission to update OIDC providers."))
      return
    }
    if (isProviderReadOnly) return

    const errors = validateForm(
      formValues,
      {
        requireProviderId: true,
        requireClientSecret: true,
      },
      t,
    )

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors)
      message.error(t("Please fix the form errors before validating"))
      return
    }

    setValidating(true)
    try {
      const response = await validateOidcConfig(buildOidcValidatePayload(formValues))
      setValidateResult(response)

      if (response.valid) {
        message.success(t("OIDC configuration validated successfully"))
      } else {
        message.error(response.message || t("Failed to validate OIDC configuration"))
      }
    } catch (error) {
      setValidateResult(null)
      message.error((error as Error).message || t("Failed to validate OIDC configuration"))
    } finally {
      setValidating(false)
    }
  }, [canUpdateOidcProviders, formValues, isCreateMode, isProviderReadOnly, message, t, validateOidcConfig])

  const performDelete = useCallback(async () => {
    if (!selectedProvider) return
    if (!canUpdateOidcProviders) {
      message.warning(t("You do not have permission to update OIDC providers."))
      return
    }
    if (isProviderReadOnly) return

    setSaving(true)
    try {
      if (!(await checkWrite())) throw new Error(t("Access Denied"))
      const response = await deleteOidcConfig(selectedProvider)
      message.success(response?.message || t("OIDC provider deleted"), {
        description: t("Changes will take effect after RustFS restarts"),
      })
      setRestartRequired(Boolean(response?.restart_required))
      await loadProviders()
    } catch (error) {
      message.error((error as Error).message || t("Failed to delete OIDC provider"))
    } finally {
      setSaving(false)
    }
  }, [
    canUpdateOidcProviders,
    checkWrite,
    deleteOidcConfig,
    isProviderReadOnly,
    loadProviders,
    message,
    selectedProvider,
    t,
  ])

  const handleDelete = useCallback(() => {
    if (!selectedProvider) return
    if (!canUpdateOidcProviders) {
      message.warning(t("You do not have permission to update OIDC providers."))
      return
    }
    if (isProviderReadOnly) return

    dialog.error({
      title: t("Delete"),
      content: t("Are you sure you want to delete this OIDC provider?"),
      positiveText: t("Confirm"),
      negativeText: t("Cancel"),
      onPositiveClick: performDelete,
    })
  }, [canUpdateOidcProviders, dialog, isProviderReadOnly, message, performDelete, selectedProvider, t])

  if (!canRead)
    return (
      <Page>
        <p role="status">{t("Access Denied")}</p>
      </Page>
    )

  return (
    <Page>
      <PageHeader
        description={
          <>
            {t("Environment-managed providers are read-only")} {t("Changes will take effect after RustFS restarts")}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("OIDC Providers")}</h1>
      </PageHeader>

      <div className="space-y-4">
        {!canUpdateOidcProviders ? (
          <Alert>
            <AlertTitle>{t("Read-only OIDC settings")}</AlertTitle>
            <AlertDescription>{t("You do not have permission to update OIDC providers.")}</AlertDescription>
          </Alert>
        ) : null}

        {loadError ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Failed to load OIDC providers")}</AlertTitle>
            <AlertDescription>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (isDirty) confirmDiscardChanges(() => void loadProviders())
                  else void loadProviders()
                }}
              >
                {t("Retry")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {loading && providers.length === 0 ? (
          <div role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            {t("Loading…")}
          </div>
        ) : loadError && providers.length === 0 ? null : (
          <div className="grid items-start gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
            <div className="min-w-0">
              <ProviderList
                providers={providers}
                loading={loading}
                paginated={!!(directory?.next || directory?.previous)}
                selectedProviderId={selectedProviderId}
                canAddProvider={canUpdateOidcProviders && !loading && !loadError && !saving && !validating}
                onAddProvider={() => requestSelection(null)}
                onSelectProvider={(providerId) => requestSelection(providerId)}
              />
              {directory && (
                <CursorPagination
                  page={directory.page}
                  previous={pageAction(directory.previous)}
                  next={pageAction(directory.next)}
                  pending={loading || loadError || saving || validating}
                />
              )}
            </div>

            <OidcForm
              values={formValues}
              errors={formErrors}
              source={selectedProvider?.source}
              isCreateMode={isCreateMode}
              isReadOnly={isReadOnly}
              secretConfigured={selectedProvider?.client_secret_configured ?? false}
              disableBeforeDelete={selectedProvider?.conditionalActions?.remove && selectedProvider.enabled}
              restartRequired={restartRequired}
              readOnlyDescription={
                loadError
                  ? t("Failed to load OIDC providers")
                  : loading
                    ? t("Loading…")
                    : !canUpdateOidcProviders
                      ? t("You do not have permission to update OIDC providers.")
                      : undefined
              }
              isSaving={saving}
              isValidating={validating}
              validateResult={validateResult}
              onChange={handleFieldChange}
              onSave={handleSave}
              onValidate={handleValidate}
              onDelete={handleDelete}
            />
          </div>
        )}
      </div>
    </Page>
  )
}
