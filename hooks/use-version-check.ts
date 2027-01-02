"use client"

import { useAdmin } from "@/contexts/api-context"

export function useVersionCheck() {
  return { getVersionCheck: useAdmin().getReleaseInfo }
}
