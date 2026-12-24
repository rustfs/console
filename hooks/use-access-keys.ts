"use client"

import { useCallback } from "react"
import { useAdmin, useApi } from "@/contexts/api-context"

export function useAccessKeys() {
  const api = useApi()
  const admin = useAdmin()

  const createServiceAccount = useCallback(
    async (data: Record<string, unknown>) => {
      return api.put("/add-service-accounts", data, { suppress403Redirect: true, suppressBodyLogging: true })
    },
    [api],
  )

  const getServiceAccount = useCallback(
    async (name: string) => {
      const detail = await admin.getServiceAccountForEdit(name)
      if (detail !== undefined) return detail
      return api.get(`/info-service-account?accessKey=${encodeURIComponent(name)}`, { suppress403Redirect: true })
    },
    [admin, api],
  )

  const updateServiceAccount = useCallback(
    async (name: string, data: Record<string, unknown>) => {
      return api.post(`/update-service-account?accessKey=${encodeURIComponent(name)}`, data, {
        suppress403Redirect: true,
        suppressBodyLogging: true,
      })
    },
    [api],
  )

  const deleteServiceAccount = useCallback(
    async (name: string) => {
      return api.delete(`/delete-service-accounts?accessKey=${encodeURIComponent(name)}`, { suppress403Redirect: true })
    },
    [api],
  )

  const createServiceAccountCreds = useCallback(
    async (data: Record<string, unknown>) => {
      return api.post("/service-account-credentials", data, { suppress403Redirect: true, suppressBodyLogging: true })
    },
    [api],
  )

  return {
    listServiceAccounts: admin.listServiceAccounts,
    listUserServiceAccounts: admin.listUserServiceAccounts,
    createServiceAccount,
    deleteServiceAccount,
    createServiceAccountCreds,
    updateServiceAccount,
    getServiceAccount,
    getManagedServiceAccount: admin.getManagedServiceAccount,
  }
}
