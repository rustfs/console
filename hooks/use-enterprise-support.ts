"use client"

import { usePermissions } from "@/hooks/use-permissions"
import { getThemeId } from "@/lib/theme/manifest"

export function useEnterpriseSupport() {
  const { isAdmin, hasResolvedAdmin } = usePermissions()
  return hasResolvedAdmin && isAdmin && getThemeId() === "default"
}
