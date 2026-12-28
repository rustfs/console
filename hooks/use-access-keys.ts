"use client"

import { useCallback, useEffect, useState } from "react"
import { useAdmin, useApi } from "@/contexts/api-context"
import type { ServiceAccountCreator } from "@/lib/admin-service-accounts"

export function useKeyCreation(open: boolean, parent?: string) {
  const { getServiceAccountCreator } = useAdmin()
  const [state, setState] = useState<{
    parent?: string
    scope: AbortSignal
    creator?: ServiceAccountCreator
    failed?: boolean
  }>()
  const [issue, setIssue] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    setIssue(false)
    setSubmitted(false)
    setState(undefined)
    if (!open) return
    const controller = new AbortController()
    const scope = controller.signal
    void getServiceAccountCreator(parent).then(
      (creator) => {
        if (!scope.aborted) setState({ parent, scope, creator })
      },
      () => {
        if (!scope.aborted) setState({ parent, scope, failed: true })
      },
    )
    return () => controller.abort()
  }, [getServiceAccountCreator, open, parent])
  const disabled = !state || state.parent !== parent || !!state.failed || submitted
  return {
    issue,
    setIssue,
    canIssue: !!state?.creator?.issue,
    disabled,
    failed: state?.failed,
    submitted,
    async submit(
      input: {
        accessKey: string
        secretKey: string
        name: string
        description: string
        expiration: string
        policy: string | null
      },
      legacy: () => Promise<unknown>,
    ) {
      if (disabled) throw new Error("Service account creation is unavailable")
      const { scope, creator } = state
      scope.throwIfAborted()
      if (!issue && !creator?.create) {
        const result = await legacy()
        scope.throwIfAborted()
        return result
      }
      const fields = {
        displayName: input.name,
        description: input.description,
        ...(input.expiration !== "9999-01-01T00:00:00.000Z" && { expireTime: input.expiration }),
        ...(input.policy !== null && { policy: JSON.parse(input.policy) }),
      }
      setSubmitted(true)
      const result = issue
        ? await creator?.issue?.(fields)
        : await creator?.create?.({ ...fields, accessKey: input.accessKey, secretKey: input.secretKey })
      scope.throwIfAborted()
      if (!result) throw new Error("Service account creation is unavailable")
      return result
    },
  }
}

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
    async (name: string, user?: string) => {
      const detail = await admin.getServiceAccountForEdit(name, user)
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
    hasIamBatch: admin.hasIamBatch,
    prepareIamBatch: admin.prepareIamBatch,
    prepareServiceAccountDeletion: admin.prepareServiceAccountDeletion,
    listUserServiceAccounts: admin.listUserServiceAccounts,
    createServiceAccount,
    deleteServiceAccount,
    createServiceAccountCreds,
    updateServiceAccount,
    getServiceAccount,
    getManagedServiceAccount: admin.getManagedServiceAccount,
  }
}
