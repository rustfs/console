// Generated from rustfs/src/admin/openapi.objects.json by scripts/generate-admin-objects.mjs.
export const objectContract = "distributed-v2"
export const objectRoutes = {
  CompleteObjectUpload: { method: "POST", path: "/rustfs/admin/objectUploads/{upload}:complete" },
  CreateEmptyObject: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objects:createEmpty" },
  CreateObjectDeletion: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objectDeletions" },
  CreateObjectDownload: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objectDownloads" },
  CreateObjectTransfer: { method: "POST", path: "/rustfs/admin/objectTransfers" },
  CreateObjectUpload: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objectUploads" },
  CreateObjectZipDownload: { method: "POST", path: "/rustfs/admin/objectZipDownloads" },
  DeleteObjectUpload: { method: "DELETE", path: "/rustfs/admin/objectUploads/{upload}" },
  GetObjectUpload: { method: "GET", path: "/rustfs/admin/objectUploads/{upload}" },
  InspectObject: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objects:inspect" },
  ListObjectEntries: { method: "GET", path: "/rustfs/admin/buckets/{bucket}/objectEntries" },
  ModifyObjectTags: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objects:modifyTags" },
  ReadObjectDownload: { method: "GET", path: "/rustfs/admin/media/objectDownloads/{download}" },
  RestoreObjectVersion: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objects:restoreVersion" },
  SearchObjectVersions: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objectVersions:search" },
  UpdateObjectProtection: { method: "POST", path: "/rustfs/admin/buckets/{bucket}/objects:updateProtection" },
  WriteObjectUploadPart: { method: "PUT", path: "/rustfs/admin/media/objectUploads/{upload}/parts/{partNumber}" },
} as const
export type ObjectMethod = keyof typeof objectRoutes
