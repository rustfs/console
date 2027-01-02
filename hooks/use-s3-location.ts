"use client"

import * as React from "react"
import { useS3Ready } from "@/contexts/s3-context"
import { buildS3Location, type S3Location } from "@/lib/s3-location"

export function useS3Location(bucket: string, key?: string, managementOnly = false): S3Location | null {
  const { serverHost, endpoint, runtimeEndpoint } = useS3Ready()
  return React.useMemo(
    () => buildS3Location(serverHost, managementOnly ? null : endpoint, bucket, key, runtimeEndpoint),
    [serverHost, endpoint, bucket, key, runtimeEndpoint, managementOnly],
  )
}
