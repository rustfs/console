"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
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
import { Textarea } from "@/components/ui/textarea"
import { useSiteReplication } from "@/hooks/use-site-replication"
import { useMessage } from "@/lib/feedback/message"
import {
  buildSiteReplicationTlsPayload,
  getSiteReplicationTlsMode,
  isHttpsSiteReplicationEndpoint,
  type SiteReplicationTlsMode,
} from "@/lib/site-replication-tls"
import type { SiteReplicationPeerInfo, SiteReplicationSyncState } from "@/types/site-replication"

interface SiteReplicationEditFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  peer: SiteReplicationPeerInfo | null
  /** True when `peer` is the site this console is connected to. */
  isLocal?: boolean
  /** Called with the saved endpoint after the server accepted the edit. */
  onSuccess?: (endpoint: string) => void
}

export function SiteReplicationEditForm({
  open,
  onOpenChange,
  peer,
  isLocal = false,
  onSuccess,
}: SiteReplicationEditFormProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const { editSiteReplication, getSiteReplicationInfo } = useSiteReplication()

  const [name, setName] = useState("")
  const [endpoint, setEndpoint] = useState("")
  const [syncState, setSyncState] = useState<SiteReplicationSyncState>("enable")
  const [objectNamingMode, setObjectNamingMode] = useState("")
  const [tlsMode, setTlsMode] = useState<SiteReplicationTlsMode>("verify")
  const [caCertPem, setCaCertPem] = useState("")
  const [endpointError, setEndpointError] = useState("")
  const [caCertPemError, setCaCertPemError] = useState("")
  const [saving, setSaving] = useState(false)

  React.useEffect(() => {
    if (!open || !peer) return

    setName(peer.name)
    setEndpoint(peer.endpoint)
    setSyncState(peer.syncState)
    setObjectNamingMode(peer.objectNamingMode)
    setTlsMode(getSiteReplicationTlsMode(peer))
    setCaCertPem(peer.caCertPem)
    setEndpointError("")
    setCaCertPemError("")
    setSaving(false)
  }, [open, peer])

  const handleCancel = () => {
    if (saving) return
    onOpenChange(false)
  }

  const handleSave = async () => {
    if (!peer || saving) return

    if (!endpoint.trim()) {
      setEndpointError(t("Endpoint is required"))
      return
    }

    if (isHttpsSiteReplicationEndpoint(endpoint) && tlsMode === "custom-ca" && !caCertPem.trim()) {
      setCaCertPemError(t("Custom CA certificate is required"))
      return
    }

    setSaving(true)
    try {
      const current = await getSiteReplicationInfo()
      const latest = current.sites.find((site) => site.deploymentId === peer.deploymentId)
      if (!latest || JSON.stringify(latest) !== JSON.stringify(peer))
        throw new Error(t("Configuration changed. Refresh and try again."))
      const tls = buildSiteReplicationTlsPayload(endpoint, tlsMode, caCertPem)
      const response = await editSiteReplication({
        ...peer,
        name: name.trim(),
        endpoint: endpoint.trim(),
        syncState,
        objectNamingMode: objectNamingMode.trim(),
        ...tls,
      })

      if (!response.success) {
        throw new Error(response.errorDetail || response.status || t("Save Failed"))
      }

      if (response.errorDetail) message.warning(response.errorDetail)
      else message.success(t("Save Success"))
      onSuccess?.(endpoint.trim())
      onOpenChange(false)
    } catch (error) {
      message.error((error as Error).message || t("Save Failed"))
    } finally {
      setSaving(false)
    }
  }

  if (!peer) {
    return null
  }

  const syncStateLabels: Partial<Record<SiteReplicationSyncState, string>> = {
    enable: t("Enabled"),
    disable: t("Disabled"),
    unknown: t("Unknown"),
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

        onOpenChange(nextOpen)
      }}
    >
      <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl">
        <DialogHeader className="space-y-2">
          <DialogTitle>{t("Edit Site")}</DialogTitle>
          <DialogDescription>
            {isLocal
              ? t(
                  "This is the address other sites use to reach this site. Update it after this server's address changes; every peer site receives the new address.",
                )
              : t(
                  "Update the peer details that RustFS uses for site replication management. Fields not shown here are preserved from the current configuration.",
                )}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="grid min-h-0 gap-4 overflow-y-auto">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="site-edit-name">{t("Site Name")}</Label>
              <Input
                id="site-edit-name"
                name="site-edit-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
                placeholder={t("Site Name")}
                spellCheck={false}
                disabled={saving}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="site-edit-sync">{t("Sync")}</Label>
              <Select value={syncState} onValueChange={(value) => setSyncState(value as SiteReplicationSyncState)}>
                <SelectTrigger id="site-edit-sync" className="w-full" aria-label={t("Sync")} disabled={saving}>
                  <SelectValue placeholder={t("Select")}>{syncStateLabels[syncState] ?? null}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="enable">{t("Enabled")}</SelectItem>
                  <SelectItem value="disable">{t("Disabled")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="site-edit-endpoint">{t("Endpoint *")}</Label>
            <Input
              id="site-edit-endpoint"
              name="site-edit-endpoint"
              type="url"
              value={endpoint}
              onChange={(event) => {
                setEndpoint(event.target.value)
                if (event.target.value.trim()) {
                  setEndpointError("")
                }
                if (!isHttpsSiteReplicationEndpoint(event.target.value)) {
                  setTlsMode("verify")
                  setCaCertPem("")
                  setCaCertPemError("")
                }
              }}
              autoComplete="off"
              placeholder="https://remote-rustfs.example.com"
              spellCheck={false}
              disabled={saving}
            />
            {endpointError ? <p className="text-sm text-destructive">{endpointError}</p> : null}
          </div>

          {isHttpsSiteReplicationEndpoint(endpoint) ? (
            <div className="space-y-3 border-s-2 border-border ps-4">
              <div className="space-y-2">
                <Label htmlFor="site-edit-tls-verification">{t("TLS Verification")}</Label>
                <Select
                  value={tlsMode}
                  onValueChange={(value) => {
                    if (!value) return
                    setTlsMode(value as SiteReplicationTlsMode)
                    setCaCertPemError("")
                  }}
                  disabled={saving}
                >
                  <SelectTrigger id="site-edit-tls-verification" className="w-full">
                    <SelectValue>{tlsModeLabels[tlsMode]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="verify">{t("Default certificate verification")}</SelectItem>
                    <SelectItem value="custom-ca">{t("Custom CA certificate")}</SelectItem>
                    <SelectItem value="skip">{t("Skip TLS verification")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {tlsMode === "custom-ca" ? (
                <div className="space-y-2">
                  <Label htmlFor="site-edit-ca-certificate">{t("Custom CA certificate")}</Label>
                  <Textarea
                    id="site-edit-ca-certificate"
                    name="site-edit-ca-certificate"
                    value={caCertPem}
                    onChange={(event) => {
                      setCaCertPem(event.target.value)
                      if (event.target.value.trim()) setCaCertPemError("")
                    }}
                    aria-invalid={Boolean(caCertPemError)}
                    aria-describedby="site-edit-ca-certificate-description"
                    className="min-h-32 font-mono"
                    placeholder="-----BEGIN CERTIFICATE-----"
                    disabled={saving}
                    spellCheck={false}
                  />
                  <p
                    id="site-edit-ca-certificate-description"
                    className={caCertPemError ? "text-sm text-destructive" : "text-xs text-muted-foreground"}
                  >
                    {caCertPemError || t("Paste the CA certificate in PEM format.")}
                  </p>
                </div>
              ) : null}

              {tlsMode === "skip" ? (
                <p role="alert" className="border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
                  {t("Certificate verification is disabled. Only use this for trusted networks.")}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="site-edit-object-naming-mode">{t("Object Naming Mode")}</Label>
            <Input
              id="site-edit-object-naming-mode"
              name="site-edit-object-naming-mode"
              value={objectNamingMode}
              onChange={(event) => setObjectNamingMode(event.target.value)}
              autoComplete="off"
              placeholder={t("Optional")}
              spellCheck={false}
              disabled={saving}
            />
          </div>

          <div className="grid gap-4 bg-muted p-4 sm:grid-cols-2">
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">{t("Deployment ID")}</p>
              <p className="font-mono text-xs break-all">{peer.deploymentId || "-"}</p>
            </div>

            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">{t("Default Bandwidth")}</p>
              <p className="text-xs">
                {peer.defaultBandwidth.set
                  ? formatBytes(peer.defaultBandwidth.limit ?? 0, "--", "/s")
                  : t("Not configured")}
              </p>
            </div>
          </div>
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={handleCancel} disabled={saving}>
            {t("Cancel")}
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
