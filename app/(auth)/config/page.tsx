"use client"

import { useRef, useState, Suspense } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { AppLoadingShell } from "@/components/app-loading-shell"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ThemeSwitcher } from "@/components/theme-switcher"
import { LanguageSwitcher } from "@/components/language-switcher"
import { ThemeLogo } from "@/components/theme/logo"
import { AuthHeroStatic } from "@/components/auth/heroes/hero-static"
import { useMessage } from "@/lib/feedback/message"
import { getLoginRoute } from "@/lib/routes"
import { configManager } from "@/lib/config"
import { checkServerHealth, getStoredS3Endpoint, normalizeS3Endpoint, setStoredS3Endpoint } from "@/lib/config-helpers"
import { getThemeManifest } from "@/lib/theme/manifest"
import { clearOidcOnDeploymentChange } from "@/lib/browser-session"
import { withUtm } from "@/lib/utm"

function saveServerHost(host: string | null) {
  if (host) window.localStorage.setItem("rustfs-server-host", host)
  else window.localStorage.removeItem("rustfs-server-host")
}

export default function ConfigPage() {
  return (
    <Suspense fallback={<AppLoadingShell />}>
      <ConfigPageContent />
    </Suspense>
  )
}

function ConfigPageContent() {
  const { t } = useTranslation()
  const router = useRouter()
  const message = useMessage()
  const theme = getThemeManifest()
  const docs = withUtm(theme.links.documentation ?? "https://docs.rustfs.com/?ref=console", "config-page")

  const configuredHost = configManager.loadRuntimeConfig()?.serverHost
  const configuredS3 = process.env.NEXT_PUBLIC_S3_ENDPOINT
  const [serverHost, setServerHost] = useState(
    () => configuredHost || (typeof window !== "undefined" && window.localStorage.getItem("rustfs-server-host")) || "",
  )
  const [s3Endpoint, setS3Endpoint] = useState(
    () =>
      configuredS3 ||
      (typeof window !== "undefined" && getStoredS3Endpoint(serverHost || window.location.origin)) ||
      "",
  )
  const s3Input = useRef<HTMLInputElement>(null)
  const [isSaving, setIsSaving] = useState(false)

  const updateServerHost = (value: string) => {
    setServerHost(value)
    if (!configuredS3) {
      setS3Endpoint(getStoredS3Endpoint(value || window.location.origin))
      s3Input.current?.setCustomValidity("")
    }
  }

  const validateAndSave = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsSaving(true)

    try {
      let endpoint: string
      try {
        endpoint = configuredS3 || normalizeS3Endpoint(s3Endpoint)
      } catch {
        s3Input.current?.setCustomValidity(t("Enter an absolute HTTP or HTTPS endpoint."))
        s3Input.current?.reportValidity()
        return
      }

      let host = serverHost.trim()
      if (host && !configuredHost) {
        host = normalizeS3Endpoint(host.includes("://") ? host : "https://" + host)
        const healthResult = await checkServerHealth(host)
        if (!healthResult.healthy) {
          message.error(
            `${t("Unable to reach RustFS server health endpoint")}: ${healthResult.error ?? t("Request failed")}`,
          )
          return
        }
      }

      const previous = configManager.getSessionScope()
      const previousHost = window.localStorage.getItem("rustfs-server-host")
      if (!configuredHost) saveServerHost(host)
      try {
        if (!configuredS3) setStoredS3Endpoint(host || window.location.origin, endpoint)
      } catch (error) {
        if (!configuredHost) saveServerHost(previousHost)
        throw error
      }
      configManager.clearCache()
      clearOidcOnDeploymentChange(previous, configManager.getSessionScope())
      message.success(t("Server configuration saved successfully"))

      window.setTimeout(() => {
        window.location.href = getLoginRoute()
      }, 200)
    } catch (error) {
      message.error(t("Invalid server address format") + ": " + (error as Error).message)
    } finally {
      setIsSaving(false)
    }
  }

  const resetToCurrentHost = () => {
    const previous = configManager.getSessionScope()
    const defaultHost = configuredHost || window.location.origin
    const savedHost = window.localStorage.getItem("rustfs-server-host")
    if (!configuredS3) {
      if (!configuredHost && savedHost && savedHost !== defaultHost && getStoredS3Endpoint(savedHost)) {
        setStoredS3Endpoint(savedHost, "")
      }
      setStoredS3Endpoint(defaultHost, "")
    }
    saveServerHost(null)
    configManager.clearCache()
    clearOidcOnDeploymentChange(previous, configManager.getSessionScope())
    setServerHost(configuredHost || "")
    setS3Endpoint(configuredS3 || "")
    message.success(t("Reset to default successfully"))

    window.setTimeout(() => {
      window.location.href = getLoginRoute()
    }, 200)
  }

  const skipConfig = () => {
    router.push("/auth/login")
  }

  return (
    <div className="auth-shell min-h-dvh bg-background">
      <div className="grid min-h-dvh w-full lg:grid-cols-[1.05fr_1fr]">
        <div className="hidden lg:block">
          <AuthHeroStatic />
        </div>
        <div className="flex min-h-dvh w-full flex-col items-center justify-center bg-background px-4 py-16 sm:px-8">
          <div className="w-full max-w-md">
            <ThemeLogo width={112} height={24} className="lg:hidden" priority />
            <div className="mt-8 lg:mt-0">
              <h1 className="block font-heading text-2xl font-semibold tracking-tight text-foreground">
                {t("Server Configuration")}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">{t("Please configure your RustFS server address")}</p>
            </div>

            <div className="mt-8 space-y-4">
              <form onSubmit={validateAndSave} autoComplete="off" aria-busy={isSaving}>
                <div className="grid gap-y-6">
                  <Field>
                    <FieldLabel htmlFor="serverHost">{t("Server Address")}</FieldLabel>
                    <FieldDescription>
                      {t(configuredHost ? "Read-only settings" : "Leave empty to use current host as default")}
                    </FieldDescription>
                    <FieldContent>
                      <Input
                        id="serverHost"
                        name="serverHost"
                        value={serverHost}
                        onChange={(e) => updateServerHost(e.target.value)}
                        readOnly={!!configuredHost}
                        disabled={isSaving}
                        type="url"
                        autoComplete="off"
                        spellCheck={false}
                        className="h-11 text-base sm:h-10 sm:text-sm"
                        placeholder="http://localhost:9001"
                      />
                    </FieldContent>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="s3Endpoint">
                      {t("S3 Endpoint")}
                      <span className="font-normal text-muted-foreground">
                        {t(configuredS3 ? "Read-only settings" : "Optional")}
                      </span>
                    </FieldLabel>
                    <FieldContent>
                      <Input
                        id="s3Endpoint"
                        name="s3Endpoint"
                        ref={s3Input}
                        aria-describedby={configuredS3 ? undefined : "s3EndpointHelp"}
                        type="url"
                        value={s3Endpoint}
                        onChange={(e) => {
                          e.target.setCustomValidity("")
                          setS3Endpoint(e.target.value)
                        }}
                        readOnly={!!configuredS3}
                        disabled={isSaving}
                        autoComplete="off"
                        spellCheck={false}
                        className="h-11 text-base sm:h-10 sm:text-sm"
                        placeholder="http://localhost:9000"
                      />
                    </FieldContent>
                    {!configuredS3 && (
                      <FieldDescription id="s3EndpointHelp">
                        {t("Use the remote RustFS API endpoint, including protocol and port if needed.")}
                      </FieldDescription>
                    )}
                  </Field>

                  <div className="flex flex-col gap-3 sm:flex-row">
                    <Button
                      type="submit"
                      className="h-11 w-full text-sm sm:h-8 sm:flex-1 sm:text-xs"
                      disabled={isSaving}
                    >
                      {t("Save Configuration")}
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 w-full text-sm sm:h-8 sm:w-auto sm:text-xs"
                      onClick={resetToCurrentHost}
                      disabled={isSaving}
                    >
                      {t("Reset")}
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      className="h-11 w-full text-sm sm:h-8 sm:w-auto sm:text-xs"
                      onClick={skipConfig}
                      disabled={isSaving}
                    >
                      {t("Skip")}
                    </Button>
                  </div>
                </div>
              </form>
            </div>

            <div className="mt-8 flex items-center justify-between gap-4 border-t pt-5">
              <p className="min-w-0 text-sm text-muted-foreground">
                {t("Need help?")}{" "}
                <Link href={docs} className="text-foreground underline-offset-4 hover:underline">
                  {t("View Documentation")}
                </Link>
              </p>
              <div className="flex shrink-0 items-center gap-1 [&_[data-slot=button]]:size-10 sm:[&_[data-slot=button]]:size-8">
                <ThemeSwitcher />
                <LanguageSwitcher />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
