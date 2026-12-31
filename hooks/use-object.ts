"use client"

import { useMemo } from "react"
import { useAdmin } from "@/contexts/api-context"
import type { ProtectionChange } from "@/lib/admin-object-client"
import { saveMedia } from "@/lib/object-media"

export function useObject(bucket: string) {
  const { objects } = useAdmin()
  return useMemo(
    () => ({
      async downloadObject(object: string, filename: string, versionId?: string, revision?: string) {
        const ticket = await objects.download(bucket, { object, versionId, revision }, "DOWNLOAD")
        await saveMedia(objects, ticket, filename || object.split("/").filter(Boolean).at(-1) || "download")
      },
      createEmptyObject(object: string, kind: "FILE" | "FOLDER", bucketEtag?: string) {
        return objects.update(bucket, "CreateEmptyObject", { object, kind, bucketEtag, ifNoneMatch: "*" })
      },
      updateProtection(object: string, change: ProtectionChange, revision?: string) {
        return objects.update(bucket, "UpdateObjectProtection", {
          object,
          change,
          ...(revision ? { revision } : { bindCurrent: true }),
        })
      },
      restoreObjectVersion(object: string, versionId: string, revision?: string, headRevision?: string) {
        return objects.update(bucket, "RestoreObjectVersion", { object, versionId, revision, headRevision })
      },
    }),
    [bucket, objects],
  )
}
