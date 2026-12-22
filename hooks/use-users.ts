"use client"

import { useCallback } from "react"
import { useApiOptional } from "@/contexts/api-context"
import {
  buildCreateUserServiceAccountRequest,
  buildListUserServiceAccountsRequest,
} from "@/lib/user-service-account-api"

export interface UserMfaStatus {
  access_key: string
  enabled: boolean
  activated_at?: string
  recovery_codes_remaining: number
}

export function useUsers() {
  const api = useApiOptional()

  type UserRequestOptions = {
    suppress403Redirect?: boolean
  }

  const listUsers = useCallback(async () => {
    if (!api) return null
    return api.get("/list-users", { suppress403Redirect: true })
  }, [api])

  const createUser = useCallback(
    async (data: Record<string, unknown>, options?: UserRequestOptions) => {
      if (!api) throw new Error("API unavailable")
      const { accessKey, ...rest } = data
      return api.put(`/add-user?accessKey=${encodeURIComponent(accessKey as string)}`, rest, {
        ...options,
        suppressBodyLogging: true,
      })
    },
    [api],
  )

  const getUser = useCallback(
    async (name: string) => {
      if (!api) return null
      return api.get(`/user-info?accessKey=${encodeURIComponent(name)}`, { suppress403Redirect: true })
    },
    [api],
  )

  const getUserMfa = useCallback(
    async (name: string) => {
      if (!api) throw new Error("API unavailable")
      const response = (await api.get(`/user/mfa?accessKey=${encodeURIComponent(name)}`, {
        suppress403Redirect: true,
      })) as UserMfaStatus
      if (response?.access_key !== name || typeof response.enabled !== "boolean")
        throw new Error("Unexpected MFA status")
      return response
    },
    [api],
  )

  const resetUserMfa = useCallback(
    async (name: string) => {
      if (!api) throw new Error("API unavailable")
      return api.delete(`/user/mfa?accessKey=${encodeURIComponent(name)}`, { suppress403Redirect: true })
    },
    [api],
  )

  const updateUser = useCallback(
    async (name: string, data: Record<string, unknown>) => {
      if (!api) return null
      return api.put(`/user/${encodeURIComponent(name)}`, data)
    },
    [api],
  )

  const changeUserStatus = useCallback(
    async (name: string, data: { status: string }) => {
      if (!api) return null
      return api.put(`/set-user-status?accessKey=${encodeURIComponent(name)}&status=${data.status}`, data, {
        suppress403Redirect: true,
      })
    },
    [api],
  )

  const deleteUser = useCallback(
    async (name: string) => {
      if (!api) return null
      return api.delete(`/remove-user?accessKey=${encodeURIComponent(name)}`, { suppress403Redirect: true })
    },
    [api],
  )

  const updateUserGroups = useCallback(
    async (name: string, data: Record<string, unknown>) => {
      if (!api) return null
      return api.put(`/user/${encodeURIComponent(name)}/groups`, data)
    },
    [api],
  )

  const getUserPolicy = useCallback(async () => {
    if (!api) return null
    return api.get("/user/policy")
  }, [api])

  const getSaUserPolicy = useCallback(
    async (name: string) => {
      if (!api) return null
      return api.get(`/user/${encodeURIComponent(name)}/policies`)
    },
    [api],
  )

  const setPolicy = useCallback(
    async (data: Record<string, unknown>) => {
      if (!api) return null
      return api.put("/set-policy", data)
    },
    [api],
  )

  const listAllUserServiceAccounts = useCallback(
    async (name: string) => {
      if (!api) return null
      const request = buildListUserServiceAccountsRequest(name)
      return api.get(request.url, { params: request.params, suppress403Redirect: true })
    },
    [api],
  )

  const createAUserServiceAccount = useCallback(
    async (name: string, data: Record<string, unknown>) => {
      if (!api) return null
      const request = buildCreateUserServiceAccountRequest(name, data)
      return api.put(request.url, request.body, { suppress403Redirect: true, suppressBodyLogging: true })
    },
    [api],
  )

  const createServiceAccountCredentials = useCallback(
    async (name: string, data: Record<string, unknown>) => {
      if (!api) return null
      return api.post(`/user/${encodeURIComponent(name)}/service-account-credentials`, data)
    },
    [api],
  )

  const isAdminUser = useCallback(async () => {
    if (!api) return null
    return api.get("/is-admin") as Promise<{ is_admin?: boolean }>
  }, [api])

  return {
    listUsers,
    createUser,
    getUser,
    getUserMfa,
    resetUserMfa,
    deleteUser,
    changeUserStatus,
    updateUser,
    updateUserGroups,
    getUserPolicy,
    setPolicy,
    getSaUserPolicy,
    listAllUserServiceAccounts,
    createAUserServiceAccount,
    createServiceAccountCredentials,
    isAdminUser,
  }
}
