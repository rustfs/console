"use client"

import { useAdmin } from "@/contexts/api-context"

export function useModuleSwitches() {
  const { getModuleSwitches, saveModuleSwitches } = useAdmin()
  return { getModuleSwitches, saveModuleSwitches }
}
