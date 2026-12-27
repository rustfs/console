"use client"

import { RiAddLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import type { OidcConfigProvider } from "@/types/oidc"

interface ProviderListProps {
  providers: OidcConfigProvider[]
  loading?: boolean
  paginated?: boolean
  selectedProviderId: string | null
  canAddProvider?: boolean
  onAddProvider: () => void
  onSelectProvider: (providerId: string) => void
}

function getSourceLabel(source: OidcConfigProvider["source"], t: (key: string) => string) {
  return source === "env" ? t("Environment Managed") : t("Persisted Configuration")
}

export function ProviderList({
  providers,
  loading = false,
  paginated = false,
  selectedProviderId,
  canAddProvider = true,
  onAddProvider,
  onSelectProvider,
}: ProviderListProps) {
  const { t } = useTranslation()

  return (
    <div
      className={cn(
        "flex max-h-80 min-h-0 flex-col overflow-hidden border-t",
        paginated ? "lg:max-h-[max(20rem,calc(100dvh-16rem))]" : "lg:max-h-none",
      )}
    >
      <div className="flex flex-col items-start gap-4 border-b py-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{t("OIDC Providers")}</h2>
          <p className="text-xs text-muted-foreground">{t("View and manage persisted OIDC providers.")}</p>
        </div>
        {canAddProvider ? (
          <Button type="button" variant="outline" size="sm" onClick={onAddProvider}>
            <RiAddLine className="size-4" aria-hidden />
            {t("Add Provider")}
          </Button>
        ) : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 px-4 py-8 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            <span>{t("Loading…")}</span>
          </div>
        ) : providers.length === 0 ? (
          <div className="flex flex-1 items-center px-4 py-8 text-start text-sm text-muted-foreground">
            {t("No OIDC providers configured yet.")}
          </div>
        ) : (
          <div className="flex flex-col">
            {providers.map((provider) => {
              const selected = provider.provider_id === selectedProviderId
              const title = provider.display_name.trim() || provider.provider_id

              return (
                <button
                  key={provider.provider_id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectProvider(provider.provider_id)}
                  className={cn(
                    "flex flex-col items-start gap-2 border-s-2 border-transparent border-b px-4 py-3 text-start transition-colors last:border-b-0 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50",
                    selected && "border-s-primary bg-selection",
                  )}
                >
                  <div className="flex w-full items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{title}</div>
                      <div className="truncate text-xs text-muted-foreground">{provider.provider_id}</div>
                    </div>
                    <Badge variant={provider.enabled ? "secondary" : "outline"}>
                      {provider.enabled ? t("Enabled") : t("Disabled")}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Badge variant="outline">{getSourceLabel(provider.source, t)}</Badge>
                    <Badge variant="outline">
                      {provider.client_secret_configured ? t("Secret Configured") : t("No Secret Configured")}
                    </Badge>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
