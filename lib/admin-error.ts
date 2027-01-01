export async function adminError(response: Response) {
  const payload = await response.json().catch(() => null)
  const error = payload?.error
  const info =
    Array.isArray(error?.details) &&
    error.details.find(
      (detail: Record<string, unknown>) =>
        detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo" && detail.domain === "admin.rustfs.com",
    )
  return Object.assign(
    new Error(typeof error?.message === "string" ? error.message : `Admin API error ${response.status}`),
    {
      status: response.status,
      code: typeof error?.status === "string" ? error.status : undefined,
      reason: typeof info?.reason === "string" ? info.reason : undefined,
    },
  )
}
