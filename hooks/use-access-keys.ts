"use client"

import { useEffect, useState } from "react"
import { useAdmin } from "@/contexts/api-context"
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
        if (scope.aborted) return
        setIssue(!!creator?.issue && !creator.create)
        setState({ parent, scope, creator, failed: !creator })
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
    canIssue: !!state?.creator?.issue && !!state.creator.create,
    disabled,
    failed: state?.failed,
    submitted,
    async submit(input: {
      accessKey: string
      secretKey: string
      name: string
      description: string
      expiration: string
      policy: string | null
    }) {
      if (disabled) throw new Error("Service account creation is unavailable")
      const { scope, creator } = state
      scope.throwIfAborted()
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
  const admin = useAdmin()
  return {
    listServiceAccounts: admin.listServiceAccounts,
    hasIamBatch: admin.hasIamBatch,
    prepareIamBatch: admin.prepareIamBatch,
    prepareServiceAccountDeletion: admin.prepareServiceAccountDeletion,
    listUserServiceAccounts: admin.listUserServiceAccounts,
    getServiceAccount: admin.getServiceAccountForEdit,
    getManagedServiceAccount: admin.getManagedServiceAccount,
  }
}
