"use client"

import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import { RiExternalLinkLine, RiRefreshLine } from "@remixicon/react"
import { CopyButton } from "@/components/copy-button"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { useAdmin } from "@/contexts/api-context"
import { useResource } from "@/hooks/use-resource"
import { formatDateTimeWithOffset } from "@/lib/functions"

const importCommand = "rc admin license import prod -"

export function SupportPeriod() {
  const { t } = useTranslation()
  const { getServerLicense } = useAdmin()
  const { data, error, loading, reload } = useResource(getServerLicense)
  const transitionAt =
    data?.status === "ACTIVE" ? data.expiresAt : data?.status === "NOT_YET_VALID" ? data.startsAt : null

  useEffect(() => {
    if (!transitionAt) return
    const deadline = Date.parse(transitionAt)
    if (!Number.isFinite(deadline)) return
    // The server is authoritative. Recheck at the transition, re-arming or reloading when a hidden tab returns.
    const maxTimeout = 2_147_483_647
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      const delay = deadline - Date.now() + 100
      if (delay <= 0) {
        reload()
        return
      }
      timer = setTimeout(delay > maxTimeout ? schedule : reload, Math.min(delay, maxTimeout))
    }
    if (deadline > Date.now()) schedule()
    const onVisible = () => {
      if (document.visibilityState !== "visible") return
      clearTimeout(timer)
      if (Date.now() >= deadline) {
        reload()
      } else {
        schedule()
      }
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [transitionAt, reload])

  const statuses = {
    ACTIVE: t("Coverage active"),
    EXPIRED: t("Expired"),
    NOT_YET_VALID: t("Not yet valid"),
    UNCONFIGURED: t("Not configured"),
    MISSING: t("No credential imported"),
  }
  const forbidden = error instanceof Error && "status" in error && error.status === 403
  return (
    <section aria-labelledby="support-heading" className="space-y-4 border-b pb-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="support-heading" className="text-base font-semibold">
            {t("Support coverage")}
          </h2>
          {data && <Badge variant={data.status === "ACTIVE" ? "default" : "secondary"}>{statuses[data.status]}</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={reload} disabled={loading}>
            <RiRefreshLine aria-hidden />
            {t("Refresh")}
          </Button>
          {data && data.status !== "UNCONFIGURED" && (
            <a
              href="https://connect.rustfs.com/buy"
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: data.status === "MISSING" ? "default" : "outline" })}
            >
              {data.status === "MISSING" ? t("Buy support") : t("View in Connect")}
              <RiExternalLinkLine aria-hidden />
            </a>
          )}
        </div>
      </div>
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Loading…")}
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {forbidden ? t("Access denied") : t("Failed to get data")}
        </p>
      ) : !data ? (
        <p className="text-sm text-muted-foreground">
          {t("This server does not advertise support status on Admin API v5.")}
        </p>
      ) : (
        <>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-[1fr_1.4fr_1.4fr_2fr]">
            {data.planCode && data.startsAt && data.expiresAt && (
              <>
                <div className="min-w-0 space-y-1">
                  <dt className="text-muted-foreground">{t("Support plan")}</dt>
                  <dd className="font-medium break-all" dir="auto">
                    {data.planCode}
                  </dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-muted-foreground">{t("Start Time")}</dt>
                  <dd className="tabular-nums">
                    <time dateTime={data.startsAt} dir="ltr">
                      {formatDateTimeWithOffset(data.startsAt)}
                    </time>
                  </dd>
                </div>
                <div className="space-y-1">
                  <dt className="text-muted-foreground">{t("Expiration")}</dt>
                  <dd className="tabular-nums">
                    <time dateTime={data.expiresAt} dir="ltr">
                      {formatDateTimeWithOffset(data.expiresAt)}
                    </time>
                  </dd>
                </div>
              </>
            )}
            <div className={data.planCode ? "min-w-0" : "col-span-full"}>
              <dt className="text-muted-foreground">{t("Deployment ID")}</dt>
              <dd className="flex items-center gap-1">
                <code className="text-xs break-all" dir="ltr">
                  {data.deploymentId}
                </code>
                <CopyButton iconOnly value={data.deploymentId} label={t("Copy deployment ID")} />
              </dd>
            </div>
          </dl>
          {data.status === "UNCONFIGURED" ? (
            <p className="text-sm text-muted-foreground">
              {t("Configure the service verification key on every node before importing.")}{" "}
              <code className="break-all" dir="ltr">
                RUSTFS_SERVER_LICENSE_PUBLIC_KEY
              </code>
            </p>
          ) : (
            <details className="text-sm">
              <summary className="w-fit cursor-pointer font-medium text-primary">
                {t("Import or renew support")}
              </summary>
              <p className="mt-2 max-w-2xl text-muted-foreground">
                {t(
                  "Copy the signed link in Connect. Replace prod with your cluster alias, run this command, paste the link and refresh this page.",
                )}
              </p>
              <div className="mt-2 flex w-fit max-w-full items-center gap-2 bg-muted px-3 py-1">
                <code dir="ltr" className="break-words">
                  {importCommand}
                </code>
                <CopyButton value={importCommand} iconOnly />
              </div>
            </details>
          )}
        </>
      )}
    </section>
  )
}
