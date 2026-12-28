export const KMS_DESCRIPTION_MAX_BYTES = 8192
export const KMS_TAG_KEY_MAX_BYTES = 128
export const KMS_TAG_VALUE_MAX_BYTES = 256
const RESERVED_TAG_KEY = "name"
const CONTROL_CHARACTER = /\p{Cc}/u
const encoder = new TextEncoder()

function kmsUtf8Length(value: string): number {
  return encoder.encode(value).length
}

export function isValidKmsDescription(value: string): boolean {
  return kmsUtf8Length(value) <= KMS_DESCRIPTION_MAX_BYTES
}

export type KmsTagField = "key" | "value"
export type KmsTagErrorReason = "empty" | "reserved" | "control" | "too_long"

export interface KmsTagValidationError {
  field: KmsTagField
  reason: KmsTagErrorReason
}

export function validateKmsTag(key: string, value: string): KmsTagValidationError | null {
  if (!key.trim()) return { field: "key", reason: "empty" }
  if (key === RESERVED_TAG_KEY) return { field: "key", reason: "reserved" }
  if (CONTROL_CHARACTER.test(key)) return { field: "key", reason: "control" }
  if (kmsUtf8Length(key) > KMS_TAG_KEY_MAX_BYTES) return { field: "key", reason: "too_long" }
  if (CONTROL_CHARACTER.test(value)) return { field: "value", reason: "control" }
  if (kmsUtf8Length(value) > KMS_TAG_VALUE_MAX_BYTES) return { field: "value", reason: "too_long" }
  return null
}

export function isReservedKmsTagKey(key: string): boolean {
  return key === RESERVED_TAG_KEY
}
