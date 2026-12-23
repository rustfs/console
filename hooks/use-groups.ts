"use client"

import { useCallback } from "react"
import { useApi, useAdmin } from "@/contexts/api-context"

export function useGroups() {
  const api = useApi()
  const admin = useAdmin()

  const listGroup = useCallback(async () => api.get("/groups", { suppress403Redirect: true }), [api])

  const getGroup = useCallback(
    async (name: string) => api.get(`/group?group=${encodeURIComponent(name)}`, { suppress403Redirect: true }),
    [api],
  )

  const viewGroup = useCallback(
    async (name: string) => (await admin.getGroupForView(name)) ?? getGroup(name),
    [admin, getGroup],
  )

  const createGroup = useCallback(async (data: Record<string, unknown>) => api.post("/groups", data), [api])

  const removeGroup = useCallback(
    async (name: string) => api.delete(`/group/${encodeURIComponent(name)}`, { suppress403Redirect: true }),
    [api],
  )

  const updateGroup = useCallback(
    async (name: string, data: Record<string, unknown>) => api.put(`/group/${encodeURIComponent(name)}`, data),
    [api],
  )

  const updateGroupStatus = useCallback(
    async (name: string, data: { status: string }) =>
      api.put(`/set-group-status?group=${encodeURIComponent(name)}&status=${data.status}`, data, {
        suppress403Redirect: true,
      }),
    [api],
  )

  const updateGroupMembers = useCallback(
    async (data: { group: string; members: string[]; isRemove: boolean; groupStatus?: string }) =>
      api.put("/update-group-members", data, { suppress403Redirect: true }),
    [api],
  )

  return {
    listGroup,
    getGroup,
    viewGroup,
    createGroup,
    removeGroup,
    updateGroup,
    updateGroupStatus,
    updateGroupMembers,
  }
}
