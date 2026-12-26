"use client"

import { useTranslation } from "react-i18next"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { isHttpsSiteReplicationEndpoint } from "@/lib/site-replication-tls"

export interface ManagementAddress {
  adminEndpoint: string
  adminCaCertPem: string
}

export function ManagementFields({
  id,
  value,
  onChange,
  disabled,
  error,
  optional = false,
  allowCa = true,
}: {
  id: string
  value: ManagementAddress
  onChange: (value: ManagementAddress) => void
  disabled: boolean
  error?: string
  optional?: boolean
  allowCa?: boolean
}) {
  const { t } = useTranslation()
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={id}>{optional ? t("Management endpoint (optional)") : `${t("Management endpoint")} *`}</Label>
        <Input
          id={id}
          name={id}
          type="url"
          value={value.adminEndpoint}
          onChange={(event) =>
            onChange({
              adminEndpoint: event.target.value,
              adminCaCertPem: isHttpsSiteReplicationEndpoint(event.target.value) ? value.adminCaCertPem : "",
            })
          }
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          placeholder="https://admin.example.com"
        />
        {error && (
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      {allowCa && isHttpsSiteReplicationEndpoint(value.adminEndpoint) && (
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor={`${id}-ca`}>
            {t("Management endpoint")} · {t("Custom CA")} ({t("Optional")})
          </Label>
          <Textarea
            id={`${id}-ca`}
            name={`${id}-ca`}
            value={value.adminCaCertPem}
            onChange={(event) => onChange({ adminEndpoint: value.adminEndpoint, adminCaCertPem: event.target.value })}
            className="min-h-20 font-mono"
            placeholder="-----BEGIN CERTIFICATE-----"
            disabled={disabled}
            spellCheck={false}
          />
        </div>
      )}
    </>
  )
}
