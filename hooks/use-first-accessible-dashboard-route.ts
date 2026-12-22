"use client"

import { useAuth } from "@/contexts/auth-context"
import { usePermissions } from "@/hooks/use-permissions"
import { DASHBOARD_ROUTE_FALLBACK, getFirstAccessibleDashboardRoute } from "@/lib/dashboard-route-meta"

export function useFirstAccessibleDashboardRoute() {
  const { isAuthenticated } = useAuth()
  const { isAdmin, canAccessPath, hasFetchedPolicy, hasResolvedAdmin, hasPendingChecks } = usePermissions()
  const ready = isAuthenticated && hasResolvedAdmin && (isAdmin || hasFetchedPolicy)
  const route = ready ? getFirstAccessibleDashboardRoute({ isAdmin, canAccessPath }) : null
  // A server-only permission can be the user's sole landing destination.
  const pending = route === DASHBOARD_ROUTE_FALLBACK && hasPendingChecks()
  return { route: pending ? null : route, isReady: ready && !pending }
}
