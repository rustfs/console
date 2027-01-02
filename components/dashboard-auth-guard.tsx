"use client"

import { Suspense, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useAuth } from "@/contexts/auth-context"
import { useAdminOptional, useApiReady } from "@/contexts/api-context"
import { useS3Ready } from "@/contexts/s3-context"
import { usePermissions } from "@/hooks/use-permissions"
import { BucketSettingsRouteContext, useBucketSettingsRoute } from "@/hooks/use-bucket-settings-route"
import { canAccessDashboardRoute } from "@/lib/dashboard-route-meta"
import { getLoginRoute } from "@/lib/routes"
import { isRegularIamSelfAccount } from "@/lib/service-account"

export function DashboardAuthGuard({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  return (
    <Suspense
      fallback={
        <div role="status" className="flex min-h-64 items-center justify-center gap-3 text-sm text-muted-foreground">
          <Spinner className="size-5" />
          <span>{t("Loading…")}</span>
        </div>
      }
    >
      <DashboardAuthGuardContent>{children}</DashboardAuthGuardContent>
    </Suspense>
  )
}

function DashboardAuthGuardContent({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const accessPath = `${pathname}${searchParams.size ? `?${searchParams}` : ""}`
  const { isAuthenticated, getIsLoggingOut, credentials } = useAuth()
  const identity = JSON.stringify([
    isAuthenticated,
    credentials?.AccessKeyId,
    credentials?.SecretAccessKey,
    credentials?.SessionToken,
  ])
  const [allowedPage, setAllowedPage] = useState<{ path: string; identity: string } | null>(null)
  const { isReady: apiReady } = useApiReady()
  const { isReady: s3Ready } = useS3Ready()
  const {
    isAdmin,
    userInfo,
    hasFetchedPolicy,
    hasResolvedAdmin,
    canAccessPath,
    hasPendingChecks,
    permissionVersion,
    hasUnavailableChecks,
    retryPermissions,
  } = usePermissions()

  const allowSelfAccessKeys = isAuthenticated && isRegularIamSelfAccount(userInfo)
  const isReady = apiReady && s3Ready
  const ready = isReady && isAuthenticated && hasResolvedAdmin && (isAdmin || hasFetchedPolicy)
  const bucket = ready && /^\/buckets\/?$/.test(pathname) ? searchParams.get("bucket") : null
  const settings = useBucketSettingsRoute(bucket, useAdminOptional()?.getBucketSettings)
  const expressRedirect = Boolean(bucket && settings?.expressRedirect)
  const unavailable = expressRedirect
    ? hasUnavailableChecks("/s3-express")
    : settings
      ? settings.unavailable
      : hasUnavailableChecks(accessPath)
  const routeAllowed = expressRedirect
    ? canAccessDashboardRoute("/s3-express", { isAdmin, canAccessPath, allowSelfAccessKeys })
    : settings
      ? Boolean(settings.page)
      : canAccessDashboardRoute(accessPath, { isAdmin, canAccessPath, allowSelfAccessKeys })
  const routePending = expressRedirect
    ? !routeAllowed && hasPendingChecks("/s3-express")
    : settings
      ? settings.pending
      : !routeAllowed && hasPendingChecks(accessPath)

  useEffect(() => {
    if (ready && expressRedirect && bucket && routeAllowed && !getIsLoggingOut()) {
      router.replace(`/s3-express?bucket=${encodeURIComponent(bucket)}&tab=properties`)
    }
  }, [ready, expressRedirect, bucket, routeAllowed, getIsLoggingOut, router])

  useEffect(() => {
    if (isReady && !isAuthenticated && !getIsLoggingOut()) {
      router.replace("/auth/login/")
    }
  }, [isAuthenticated, isReady, getIsLoggingOut, router])

  useEffect(() => {
    if (ready && !getIsLoggingOut() && !routeAllowed && !routePending && !unavailable) {
      router.replace("/403/")
    }
  }, [ready, getIsLoggingOut, routeAllowed, routePending, unavailable, router, permissionVersion, accessPath])

  // Background refreshes must not unmount the page that requested them.
  const preservePage =
    !settings &&
    ready &&
    !routeAllowed &&
    (routePending || unavailable) &&
    allowedPage?.path === accessPath &&
    allowedPage?.identity === identity
  if (ready && routeAllowed && (allowedPage?.path !== accessPath || allowedPage?.identity !== identity)) {
    setAllowedPage({ path: accessPath, identity })
  } else if (
    allowedPage &&
    (!ready ||
      allowedPage.path !== accessPath ||
      allowedPage.identity !== identity ||
      (!routeAllowed && !routePending && !unavailable))
  ) {
    setAllowedPage(null)
  }
  if (ready && !routeAllowed && !preservePage && unavailable) {
    return (
      <div
        role="alert"
        className="flex min-h-64 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"
      >
        <p>{t("Unable to check permissions. Refresh and try again.")}</p>
        <Button variant="outline" onClick={settings?.retry ?? retryPermissions}>
          {t("Refresh")}
        </Button>
      </div>
    )
  }
  if (
    !isReady ||
    !isAuthenticated ||
    !hasResolvedAdmin ||
    (!isAdmin && !hasFetchedPolicy) ||
    (!routeAllowed && routePending && !preservePage)
  ) {
    return (
      <div className="flex min-h-64 flex-col items-center justify-center gap-3">
        <div role="status" className="flex items-center gap-3 text-sm text-muted-foreground">
          <Spinner className="size-5" />
          <span>{t("Loading…")}</span>
        </div>
        {!isAuthenticated && (
          <Button
            variant="link"
            className="min-h-11 sm:min-h-0"
            nativeButton={false}
            role="link"
            render={<a href={getLoginRoute()} />}
          >
            {t("Back to Login")}
          </Button>
        )}
      </div>
    )
  }

  if (!routeAllowed && !preservePage) {
    return null
  }

  return (
    <BucketSettingsRouteContext.Provider value={settings?.page}>
      {preservePage && unavailable && (
        <div role="alert" className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground">
          <p>{t("Unable to check permissions. Refresh and try again.")}</p>
          <Button variant="outline" onClick={retryPermissions}>
            {t("Refresh")}
          </Button>
        </div>
      )}
      {children}
    </BucketSettingsRouteContext.Provider>
  )
}
