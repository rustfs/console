"use client"

import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Card, CardHeader, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { useSSE } from "@/hooks/use-sse"

// GET /kms/config is redacted and does not include a safe reconfiguration baseline.
export function KmsConfigurationSummary() {
  const { t } = useTranslation()
  const { getConfiguration } = useSSE()
  const [config, setConfig] = useState<Awaited<ReturnType<typeof getConfiguration>> | null>(null)
  const [failed, setFailed] = useState(false)
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let active = true
    setFailed(false)
    getConfiguration().then(
      (data) => {
        if (active) setConfig(data)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [getConfiguration, version])
  return (
    <Card id="kms-configuration" className="configuration-panel scroll-mt-24">
      <CardHeader>
        <h2 className="text-base font-semibold">{t("KMS Configuration")}</h2>
      </CardHeader>
      <CardContent className="space-y-4">
        {failed ? (
          <div role="alert" className="flex items-center gap-2">
            {t("Failed to get data")}
            <Button variant="outline" onClick={() => setVersion((v) => v + 1)}>
              {t("Retry")}
            </Button>
          </div>
        ) : !config ? (
          <p role="status">{t("Loading…")}</p>
        ) : (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 text-sm">
            <dt className="text-muted-foreground">{t("Backend")}</dt>
            <dd>{config.backend}</dd>
            <dt className="text-muted-foreground">{t("Default SSE Key")}</dt>
            <dd className="break-all">{config.default_key_id ?? "—"}</dd>
            <dt className="text-muted-foreground">{t("Cache")}</dt>
            <dd>{config.cache_enabled ? t("Enabled") : t("Disabled")}</dd>
          </dl>
        )}
        <p className="text-sm text-muted-foreground">
          {t("Editing requires the full KMS service configuration. The available summary is read-only.")}
        </p>
      </CardContent>
    </Card>
  )
}
