"use client"

import { useAdmin } from "@/contexts/api-context"

export function useGroups() {
  const admin = useAdmin()
  return {
    viewGroup: admin.getGroupForView,
    getGroupForEdit: admin.getGroupForEdit,
    prepareGroupCreation: admin.prepareGroupCreation,
  }
}
