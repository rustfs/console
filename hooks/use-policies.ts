"use client"

import { useCallback } from "react"
import { useApi, useAdmin } from "@/contexts/api-context"
import { normalizePolicyStatements } from "@/lib/user-policy"

export function usePolicies() {
  const api = useApi()
  const admin = useAdmin()

  const listPolicies = useCallback(async () => api.get("/list-canned-policies", { suppress403Redirect: true }), [api])

  const addPolicy = useCallback(
    async (name: string, data: unknown) =>
      api.put(`/add-canned-policy?name=${encodeURIComponent(name)}`, data, {
        suppress403Redirect: true,
        suppressBodyLogging: true,
      }),
    [api],
  )

  const getPolicy = useCallback(
    async (policyName: string) =>
      api.get(`/info-canned-policy?name=${encodeURIComponent(policyName)}`, { suppress403Redirect: true }),
    [api],
  )

  const viewPolicy = useCallback(
    async (name: string) => (await admin.getPolicyForView(name)) ?? getPolicy(name),
    [admin, getPolicy],
  )

  const removePolicy = useCallback(
    async (policyName: string) =>
      api.delete(`/remove-canned-policy?name=${encodeURIComponent(policyName)}`, { suppress403Redirect: true }),
    [api],
  )

  const listUsersForPolicy = useCallback(
    async (policyName: string) => api.get(`/policy/${encodeURIComponent(policyName)}/users`),
    [api],
  )

  const listGroupsForPolicy = useCallback(async () => api.get("/groups"), [api])

  const setPolicyMultiple = useCallback(
    async (data: Record<string, unknown>) => api.put("/set-policy-multi", data),
    [api],
  )

  const setUserOrGroupPolicy = useCallback(
    async (data: { policyName?: string[]; userOrGroup?: string; isGroup?: boolean }) => {
      const uniquePolicies = data.policyName ? Array.from(new Set(data.policyName)) : undefined
      const params: Record<string, string> = {}
      if (uniquePolicies?.length) params.policyName = uniquePolicies.join(",")
      if (data.userOrGroup) params.userOrGroup = data.userOrGroup
      if (data.isGroup !== undefined) params.isGroup = String(data.isGroup)
      return api.put("/set-user-or-group-policy", {}, { params, suppress403Redirect: true })
    },
    [api],
  )

  const getPolicyByUserName = useCallback(
    async (userName: string) => {
      const userInfo = (await api.get(`/user-info?accessKey=${encodeURIComponent(userName)}`, {
        suppress403Redirect: true,
      })) as {
        policyName?: string
        memberOf?: string[]
      }

      const directPolicyNames = userInfo?.policyName?.split(",").filter(Boolean) ?? []
      const memberOf = userInfo?.memberOf ?? []
      const groupPoliciesMap: Record<string, string[]> = {}

      if (memberOf.length > 0) {
        await Promise.all(
          memberOf.map(async (groupName) => {
            const groupInfo = (await api.get(`/group?group=${encodeURIComponent(groupName)}`, {
              suppress403Redirect: true,
            })) as { policy?: string }
            const groupPolicyNames = groupInfo.policy?.split(",").filter(Boolean) ?? []
            if (groupPolicyNames.length > 0) {
              groupPoliciesMap[groupName] = groupPolicyNames
            }
          }),
        )
      }

      const allPolicyNames = new Set<string>()
      directPolicyNames.forEach((policyName) => allPolicyNames.add(policyName))
      Object.values(groupPoliciesMap).forEach((policyNames) => {
        policyNames.forEach((policyName) => allPolicyNames.add(policyName))
      })

      const policyStatement: Record<string, unknown>[] = []

      if (allPolicyNames.size > 0) {
        await Promise.all(
          Array.from(allPolicyNames).map(async (policyName) => {
            const policyInfo = (await getPolicy(policyName)) as { policy?: unknown }
            policyStatement.push(...normalizePolicyStatements(policyName, policyInfo.policy ?? {}))
          }),
        )
      }

      return {
        ID: "",
        Version: "2012-10-17",
        Statement: policyStatement,
      }
    },
    [api, getPolicy],
  )

  const getUserPolicyPreview = useCallback(
    async (name: string, signal: AbortSignal) => {
      const preview = await admin.getUserPolicyPreview(name, signal)
      if (!preview) throw new Error("User policy preview is unavailable")
      return preview
    },
    [admin],
  )

  return {
    listPolicies,
    getPolicy,
    viewPolicy,
    addPolicy,
    removePolicy,
    listUsersForPolicy,
    listGroupsForPolicy,
    setPolicyMultiple,
    setUserOrGroupPolicy,
    getPolicyByUserName,
    getUserPolicyPreview,
  }
}
