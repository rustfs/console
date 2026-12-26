"use client"

import * as React from "react"
import { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiCloseLine } from "@remixicon/react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useSiteReplication } from "@/hooks/use-site-replication"
import { useMessage } from "@/lib/feedback/message"
import { replicationAdminOrigin } from "@/lib/admin-replication"
import { SiteChangeUnconfirmed } from "@/lib/admin-site-actions"
import type { SiteOverview } from "@/lib/admin-site-overview"
import {
  matchesSiteBinding,
  siteDeploymentId,
  type RegisteredSite,
  type SiteBinding,
} from "@/lib/site-replication-bindings"
import { ManagementFields } from "./management-fields"
import {
  buildSiteReplicationTlsPayload,
  isHttpsSiteReplicationEndpoint,
  type SiteReplicationTlsMode,
} from "@/lib/site-replication-tls"

interface SiteReplicationNewFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: (initialSyncError?: string) => void
  isConfigured?: boolean
  canReadSites?: boolean
  topology?: SiteOverview
  onNativeSuccess?: (next: SiteOverview) => void
}

interface SiteFormErrors {
  adminEndpoint: string
  deploymentId: string
  endpoint: string
  accessKey: string
  secretKey: string
  caCertPem: string
}

function createRemoteSite(): RegisteredSite {
  return {
    deploymentId: "",
    adminEndpoint: "",
    adminCaCertPem: "",
    name: "",
    endpoint: "",
    accessKey: "",
    secretKey: "",
    skipTlsVerify: false,
    caCertPem: "",
  }
}

function createErrors(): SiteFormErrors {
  return {
    deploymentId: "",
    adminEndpoint: "",
    endpoint: "",
    accessKey: "",
    secretKey: "",
    caCertPem: "",
  }
}

function normalizeEndpoint(value: string) {
  return value.trim().replace(/\/+$/, "").toLowerCase()
}

export function SiteReplicationNewForm({
  open,
  onOpenChange,
  onSuccess,
  isConfigured = false,
  canReadSites = true,
  topology,
  onNativeSuccess,
}: SiteReplicationNewFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { addSiteReplication, getLocalSiteId, registerEndpoints } = useSiteReplication()

  const nativeAdd = topology?.actions?.add
  // The join snapshot must include every existing remote site. Only the
  // operator supplies credentials, even for peers that are already registered.
  const incumbents = useMemo(
    () =>
      nativeAdd && topology.localDeploymentId
        ? topology.sites.filter((site) => site.deploymentId !== topology.localDeploymentId)
        : [],
    [nativeAdd, topology],
  )

  const [sites, setSites] = useState<RegisteredSite[]>([createRemoteSite()])
  const [separateEndpoints, setSeparateEndpoints] = useState(false)
  const [registrationNotice, setRegistrationNotice] = useState("")
  const [registered, setRegistered] = useState<SiteBinding[]>([])
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [errors, setErrors] = useState<SiteFormErrors[]>([createErrors()])
  const [tlsModes, setTlsModes] = useState<SiteReplicationTlsMode[]>(["verify"])
  const [replicateIlmExpiry, setReplicateIlmExpiry] = useState(false)
  const [saving, setSaving] = useState(false)

  const resetForm = useCallback(() => {
    setSeparateEndpoints(false)
    setRegistrationNotice("")
    setRegistered([])
    setUnconfirmed(false)
    const initial = incumbents.map(({ name, endpoint, adminEndpoint, deploymentId }) => ({
      ...createRemoteSite(),
      name,
      endpoint,
      adminEndpoint: adminEndpoint ?? "",
      deploymentId,
    }))
    initial.push(createRemoteSite())
    setSites(initial)
    setErrors(initial.map(createErrors))
    setTlsModes(initial.map(() => "verify"))
    setReplicateIlmExpiry(false)
    setSaving(false)
  }, [incumbents])

  React.useEffect(() => {
    if (open) {
      resetForm()
    }
  }, [open, resetForm])

  const title = useMemo(() => (isConfigured ? t("Add Site") : t("Set Up Site Replication")), [isConfigured, t])
  const siteCountLabel = useMemo(
    () => `${sites.length} ${sites.length === 1 ? t("site") : t("sites")}`,
    [sites.length, t],
  )

  const firstNew = incumbents.length + Number(separateEndpoints)
  const toggleEndpoints = async (enabled: boolean) => {
    if (saving) return
    setRegistrationNotice("")
    if (!enabled) {
      setSites(
        sites.slice(1).map((site, index) => ({
          ...site,
          adminEndpoint: nativeAdd ? site.adminEndpoint : "",
          adminCaCertPem: "",
          deploymentId: incumbents[index]?.deploymentId ?? "",
        })),
      )
      setErrors(errors.slice(1).map(createErrors))
      setTlsModes(tlsModes.slice(1))
      setSeparateEndpoints(false)
      return
    }
    setSaving(true)
    try {
      const deploymentId = topology?.localDeploymentId || (await getLocalSiteId())
      setSites([{ ...createRemoteSite(), deploymentId }, ...sites])
      setErrors([createErrors(), ...errors])
      setTlsModes(["verify", ...tlsModes.map<SiteReplicationTlsMode>((mode) => (mode === "skip" ? "verify" : mode))])
      setSeparateEndpoints(true)
    } catch {
      setRegistrationNotice(
        t("The current site could not be identified because the server did not report its deployment ID."),
      )
    } finally {
      setSaving(false)
    }
  }

  const updateSite = (
    index: number,
    field: "name" | "endpoint" | "accessKey" | "secretKey" | "deploymentId",
    value: string,
  ) => {
    setRegistrationNotice("")
    setSites((prev) =>
      prev.map((site, siteIndex) => {
        if (siteIndex !== index) return site
        if (field === "endpoint" && !isHttpsSiteReplicationEndpoint(value)) {
          return { ...site, endpoint: value, skipTlsVerify: false, caCertPem: "" }
        }
        return { ...site, [field]: value }
      }),
    )

    if (field === "endpoint" && !isHttpsSiteReplicationEndpoint(value)) {
      setTlsModes((prev) => prev.map((mode, modeIndex) => (modeIndex === index ? "verify" : mode)))
    }

    if (field !== "name") {
      setErrors((prev) =>
        prev.map((error, errorIndex) =>
          errorIndex === index && value.trim()
            ? {
                ...error,
                [field]: "",
                ...(field === "endpoint" && !isHttpsSiteReplicationEndpoint(value) ? { caCertPem: "" } : {}),
              }
            : error,
        ),
      )
    }
  }

  const addSite = () => {
    setRegistrationNotice("")
    setSites((prev) => [...prev, createRemoteSite()])
    setErrors((prev) => [...prev, createErrors()])
    setTlsModes((prev) => [...prev, "verify"])
  }

  const removeSite = (index: number) => {
    if (sites.length <= firstNew + 1 || index < firstNew) return
    setRegistrationNotice("")
    setSites((prev) => prev.filter((_, siteIndex) => siteIndex !== index))
    setErrors((prev) => prev.filter((_, errorIndex) => errorIndex !== index))
    setTlsModes((prev) => prev.filter((_, modeIndex) => modeIndex !== index))
  }

  const validate = () => {
    let valid = true
    const nextErrors = sites.map(() => createErrors())
    const seenEndpoints = new Set<string>()
    const seenIds = new Set<string>()

    sites.forEach((site, index) => {
      if (!site.endpoint.trim()) {
        nextErrors[index].endpoint = t("Endpoint is required")
        valid = false
      } else {
        const normalizedEndpoint =
          separateEndpoints || nativeAdd ? replicationAdminOrigin(site.endpoint) : normalizeEndpoint(site.endpoint)
        if (!normalizedEndpoint) {
          nextErrors[index].endpoint = t("Invalid server address format")
          valid = false
        } else {
          if (seenEndpoints.has(normalizedEndpoint)) {
            nextErrors[index].endpoint = t("Endpoint must be unique")
            valid = false
          }
          seenEndpoints.add(normalizedEndpoint)
        }
      }

      if (separateEndpoints) {
        const id = siteDeploymentId(site.deploymentId.trim())
        if (!id || seenIds.has(id)) {
          nextErrors[index].deploymentId = t("Invalid configuration")
          valid = false
        }
        seenIds.add(id)
      }
      if (separateEndpoints || nativeAdd) {
        if (!replicationAdminOrigin(site.adminEndpoint)) {
          nextErrors[index].adminEndpoint = t("Invalid server address format")
          valid = false
        }
      }

      if (!site.accessKey.trim()) {
        nextErrors[index].accessKey = t("Access Key is required")
        valid = false
      }

      if (!site.secretKey.trim()) {
        nextErrors[index].secretKey = t("Secret Key is required")
        valid = false
      }

      if (isHttpsSiteReplicationEndpoint(site.endpoint) && tlsModes[index] === "custom-ca" && !site.caCertPem.trim()) {
        nextErrors[index].caCertPem = t("Custom CA certificate is required")
        valid = false
      }
    })

    setErrors(nextErrors)
    if (!valid) {
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('#site-registration [aria-invalid="true"]')?.focus(),
      )
    }
    return valid
  }

  const handleSave = async (registerOnly = false) => {
    if (saving || !validate()) return

    setSaving(true)
    setRegistrationNotice("")
    try {
      const payload = sites.map((site, index) => ({
        ...site,
        ...(separateEndpoints && {
          endpoint: replicationAdminOrigin(site.endpoint)!,
          deploymentId: site.deploymentId.trim(),
        }),
        ...buildSiteReplicationTlsPayload(site.endpoint, tlsModes[index] ?? "verify", site.caCertPem),
      }))
      if (separateEndpoints && registerOnly) {
        setRegistered(await registerEndpoints(payload))
        setRegistrationNotice(
          t("Registered on this site. Register the same addresses on the other sites before saving."),
        )
        return
      }
      if (nativeAdd) {
        if (
          separateEndpoints &&
          (registered.length !== payload.length ||
            !payload.every((site, index) => matchesSiteBinding(site, registered[index])))
        ) {
          setRegistrationNotice(t("Register on this site"))
          return
        }
        // Local credentials authenticate the explicit registration only.
        const result = await nativeAdd(separateEndpoints ? payload.slice(1) : payload)
        onNativeSuccess?.(result)
        message.success(t("Site replication configuration saved"))
        onOpenChange(false)
        resetForm()
        return
      }
      const response = await addSiteReplication(payload, { replicateIlmExpiry, separateEndpoints })

      if (!response.success) {
        throw new Error(response.errorDetail || response.status || t("Save Failed"))
      }

      const syncError = response.initialSyncErrorMessage || response.errorDetail
      if (syncError) message.warning(t("Configuration saved with synchronization errors."))
      else message.success(t("Site replication configuration saved"))
      onSuccess?.(syncError)
      onOpenChange(false)
      resetForm()
    } catch (error) {
      if (nativeAdd && !registerOnly) {
        const operation = error instanceof SiteChangeUnconfirmed ? error.operation : ""
        setUnconfirmed(true)
        setRegistrationNotice(
          [t("Refresh and check the site registrations and topology before retrying."), operation]
            .filter(Boolean)
            .join(" "),
        )
      } else if (separateEndpoints)
        setRegistrationNotice(
          registerOnly
            ? t("Registration not confirmed. Check the deployment IDs, endpoints, credentials and TLS settings.")
            : t("Refresh and check the site registrations and topology before retrying."),
        )
      else message.error((error as Error).message || t("Save Failed"))
    } finally {
      setSaving(false)
    }
  }

  const handleCancel = () => {
    if (saving) return
    onOpenChange(false)
    resetForm()
  }

  const tlsModeLabels: Record<SiteReplicationTlsMode, string> = {
    verify: t("Default certificate verification"),
    "custom-ca": t("Custom CA certificate"),
    skip: t("Skip TLS verification"),
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal={saving}
      onOpenChange={(nextOpen) => {
        if (saving && !nextOpen) {
          return
        }

        if (!nextOpen) resetForm()
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent id="site-registration" className="max-h-[min(94dvh,54rem)] sm:max-w-3xl" aria-busy={saving}>
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-3">
            <DialogTitle>{title}</DialogTitle>
            <Badge variant="outline">{siteCountLabel}</Badge>
          </div>
          <DialogDescription>
            {separateEndpoints
              ? t("Use addresses the servers can reach. Register all sites in each Console, then save on one site.")
              : t(
                  "The current site is detected automatically by the server. Add one or more remote sites to join the replication group.",
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-6">
          {canReadSites && (
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="site-separate-endpoints">{t("Separate S3 and management endpoints")}</Label>
              <Switch
                id="site-separate-endpoints"
                name="site-separate-endpoints"
                checked={separateEndpoints}
                disabled={saving}
                onCheckedChange={toggleEndpoints}
              />
            </div>
          )}
          {sites.map((site, index) => (
            <fieldset key={index} className="space-y-5 border-b pb-6 last:border-b-0 last:pb-0">
              <legend className="sr-only">
                {separateEndpoints && !index
                  ? t("Current Site")
                  : `${t("Remote Site")} ${index + (separateEndpoints ? 0 : 1)}`}
              </legend>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">
                      {separateEndpoints && !index
                        ? t("Current Site")
                        : `${t("Remote Site")} ${index + (separateEndpoints ? 0 : 1)}`}
                    </Badge>
                    {!site.name.trim() && !(nativeAdd && separateEndpoints && !index) ? (
                      <Badge variant="outline">{t("Name inferred from endpoint if left blank")}</Badge>
                    ) : null}
                  </div>
                </div>

                {sites.length > firstNew + 1 && index >= firstNew ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("Delete")}
                    onClick={() => removeSite(index)}
                    disabled={saving}
                  >
                    <RiCloseLine className="size-4" aria-hidden />
                  </Button>
                ) : null}
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                {separateEndpoints && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label htmlFor={`site-deployment-${index}`}>{t("Deployment ID")} *</Label>
                    <Input
                      id={`site-deployment-${index}`}
                      name={`site-deployment-${index}`}
                      value={site.deploymentId}
                      readOnly={index < firstNew}
                      disabled={saving}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(event) => updateSite(index, "deploymentId", event.target.value)}
                      aria-invalid={!!errors[index]?.deploymentId}
                      aria-describedby={errors[index]?.deploymentId ? `site-deployment-error-${index}` : undefined}
                    />
                    {errors[index]?.deploymentId && (
                      <p id={`site-deployment-error-${index}`} role="alert" className="text-sm text-destructive">
                        {errors[index].deploymentId}
                      </p>
                    )}
                  </div>
                )}
                <div className={separateEndpoints || nativeAdd ? "space-y-2" : "space-y-2 sm:col-span-2"}>
                  <Label htmlFor={`site-endpoint-${index}`}>
                    {separateEndpoints || nativeAdd ? `${t("S3 Endpoint")} *` : t("Endpoint *")}
                  </Label>
                  <Input
                    id={`site-endpoint-${index}`}
                    name={`site-endpoint-${index}`}
                    aria-invalid={!!errors[index]?.endpoint}
                    aria-describedby={errors[index]?.endpoint ? `site-endpoint-error-${index}` : undefined}
                    type="url"
                    value={site.endpoint}
                    readOnly={index >= Number(separateEndpoints) && index < firstNew}
                    onChange={(event) => updateSite(index, "endpoint", event.target.value)}
                    autoComplete="off"
                    placeholder="https://remote-rustfs.example.com"
                    spellCheck={false}
                    disabled={saving}
                  />
                  {errors[index]?.endpoint ? (
                    <p id={`site-endpoint-error-${index}`} role="alert" className="text-sm text-destructive">
                      {errors[index].endpoint}
                    </p>
                  ) : separateEndpoints ? null : (
                    <p className="text-xs text-muted-foreground">
                      {t("Use the remote RustFS API endpoint, including protocol and port if needed.")}
                    </p>
                  )}
                </div>
                {(separateEndpoints || nativeAdd) && (
                  <ManagementFields
                    allowCa={separateEndpoints}
                    id={`site-admin-${index}`}
                    value={site}
                    onChange={(value) => {
                      setRegistrationNotice("")
                      setSites(sites.map((current, i) => (i === index ? { ...current, ...value } : current)))
                      setErrors(errors.map((current, i) => (i === index ? { ...current, adminEndpoint: "" } : current)))
                    }}
                    disabled={saving}
                    error={errors[index]?.adminEndpoint}
                  />
                )}
                <div className="space-y-2">
                  <Label htmlFor={`site-access-${index}`}>{t("Access Key *")}</Label>
                  <Input
                    id={`site-access-${index}`}
                    name={`site-access-${index}`}
                    aria-invalid={!!errors[index]?.accessKey}
                    aria-describedby={errors[index]?.accessKey ? `site-access-error-${index}` : undefined}
                    value={site.accessKey}
                    onChange={(event) => updateSite(index, "accessKey", event.target.value)}
                    autoComplete="off"
                    placeholder={t("Access Key")}
                    spellCheck={false}
                    disabled={saving}
                  />
                  {errors[index]?.accessKey ? (
                    <p id={`site-access-error-${index}`} role="alert" className="text-sm text-destructive">
                      {errors[index].accessKey}
                    </p>
                  ) : separateEndpoints ? null : (
                    <p className="text-xs text-muted-foreground">
                      {t("Administrator access key for the remote site.")}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`site-secret-${index}`}>{t("Secret Key *")}</Label>
                  <Input
                    id={`site-secret-${index}`}
                    name={`site-secret-${index}`}
                    aria-invalid={!!errors[index]?.secretKey}
                    aria-describedby={errors[index]?.secretKey ? `site-secret-error-${index}` : undefined}
                    type="password"
                    value={site.secretKey}
                    onChange={(event) => updateSite(index, "secretKey", event.target.value)}
                    autoComplete="off"
                    placeholder={t("Secret Key")}
                    spellCheck={false}
                    disabled={saving}
                  />
                  {errors[index]?.secretKey ? (
                    <p id={`site-secret-error-${index}`} role="alert" className="text-sm text-destructive">
                      {errors[index].secretKey}
                    </p>
                  ) : separateEndpoints ? null : (
                    <p className="text-xs text-muted-foreground">
                      {t("The value is used only for the initial join request.")}
                    </p>
                  )}
                </div>
                {!(nativeAdd && separateEndpoints && !index) && (
                  <div className="space-y-2">
                    <Label htmlFor={`site-name-${index}`}>{t("Site Name")}</Label>
                    <Input
                      id={`site-name-${index}`}
                      name={`site-name-${index}`}
                      value={site.name}
                      readOnly={index < firstNew}
                      onChange={(event) => updateSite(index, "name", event.target.value)}
                      autoComplete="off"
                      placeholder={t("Site Name")}
                      spellCheck={false}
                      disabled={saving}
                    />
                  </div>
                )}
                {isHttpsSiteReplicationEndpoint(site.endpoint) ? (
                  <div className="space-y-3 border-s-2 border-border ps-4 sm:col-span-2">
                    <div className="space-y-2">
                      <Label htmlFor={`site-tls-verification-${index}`}>{t("TLS Verification")}</Label>
                      <Select
                        value={tlsModes[index] ?? "verify"}
                        onValueChange={(value) => {
                          if (!value) return
                          const mode = value as SiteReplicationTlsMode
                          setTlsModes((prev) =>
                            prev.map((current, modeIndex) => (modeIndex === index ? mode : current)),
                          )
                          const tls = buildSiteReplicationTlsPayload(site.endpoint, mode, site.caCertPem)
                          setSites((prev) =>
                            prev.map((current, siteIndex) => (siteIndex === index ? { ...current, ...tls } : current)),
                          )
                          setErrors((prev) =>
                            prev.map((error, errorIndex) =>
                              errorIndex === index ? { ...error, caCertPem: "" } : error,
                            ),
                          )
                        }}
                        disabled={saving}
                      >
                        <SelectTrigger id={`site-tls-verification-${index}`} className="w-full">
                          <SelectValue>{tlsModeLabels[tlsModes[index] ?? "verify"]}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="verify">{t("Default certificate verification")}</SelectItem>
                          <SelectItem value="custom-ca">{t("Custom CA certificate")}</SelectItem>
                          {!separateEndpoints && !nativeAdd && (
                            <SelectItem value="skip">{t("Skip TLS verification")}</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </div>

                    {tlsModes[index] === "custom-ca" ? (
                      <div className="space-y-2">
                        <Label htmlFor={`site-ca-certificate-${index}`}>{t("Custom CA certificate")}</Label>
                        <Textarea
                          id={`site-ca-certificate-${index}`}
                          name={`site-ca-certificate-${index}`}
                          value={site.caCertPem}
                          onChange={(event) => {
                            const caCertPem = event.target.value
                            setSites((prev) =>
                              prev.map((current, siteIndex) =>
                                siteIndex === index ? { ...current, skipTlsVerify: false, caCertPem } : current,
                              ),
                            )
                            if (caCertPem.trim()) {
                              setErrors((prev) =>
                                prev.map((error, errorIndex) =>
                                  errorIndex === index ? { ...error, caCertPem: "" } : error,
                                ),
                              )
                            }
                          }}
                          aria-invalid={Boolean(errors[index]?.caCertPem)}
                          aria-describedby={`site-ca-certificate-description-${index}`}
                          className="min-h-32 font-mono"
                          placeholder="-----BEGIN CERTIFICATE-----"
                          disabled={saving}
                          spellCheck={false}
                        />
                        {errors[index]?.caCertPem ? (
                          <p id={`site-ca-certificate-description-${index}`} className="text-sm text-destructive">
                            {errors[index].caCertPem}
                          </p>
                        ) : (
                          <p id={`site-ca-certificate-description-${index}`} className="text-xs text-muted-foreground">
                            {t("Paste the CA certificate in PEM format.")}
                          </p>
                        )}
                      </div>
                    ) : null}

                    {tlsModes[index] === "skip" ? (
                      <p
                        role="alert"
                        className="border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive"
                      >
                        {t("Certificate verification is disabled. Only use this for trusted networks.")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </fieldset>
          ))}
          <Button type="button" variant="outline" onClick={addSite} disabled={saving}>
            <RiAddLine className="size-4" aria-hidden />
            {t("Add Site")}
          </Button>
          {!nativeAdd && (
            <div className="flex items-start justify-between gap-5 border-t pt-6">
              <div className="space-y-2">
                <label htmlFor="site-replication-ilm-expiry" className="text-sm font-medium">
                  {t("Replicate ILM Expiry")}
                </label>
                <p className="max-w-lg text-xs text-muted-foreground">
                  {t("When enabled, lifecycle expiry rule metadata is propagated to every peer site in the group.")}
                </p>
              </div>
              <Switch
                id="site-replication-ilm-expiry"
                name="site-replication-ilm-expiry"
                checked={replicateIlmExpiry}
                onCheckedChange={setReplicateIlmExpiry}
                disabled={saving}
              />
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          {registrationNotice && (
            <p role="status" className="min-w-0 flex-1 text-sm">
              {registrationNotice}
            </p>
          )}
          <Button type="button" variant="outline" onClick={handleCancel} disabled={saving}>
            {t("Cancel")}
          </Button>
          {separateEndpoints && (
            <Button type="button" variant="outline" disabled={saving} onClick={() => handleSave(true)}>
              {t("Register on this site")}
            </Button>
          )}
          <Button type="button" onClick={() => handleSave()} disabled={saving || unconfirmed}>
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
