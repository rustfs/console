// A key is destroyed in two steps: only one already scheduled for deletion can be deleted immediately.
export function isKeyPendingDeletion(status?: string | null): boolean {
  return (status ?? "").toLowerCase().includes("pendingdeletion")
}

export function isImmediateKeyDeletionConfirmed(keyId: string, typedKeyId: string): boolean {
  return keyId.length > 0 && typedKeyId === keyId
}
