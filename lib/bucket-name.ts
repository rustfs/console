const BUCKET_NAME_MIN_LENGTH = 3
const BUCKET_NAME_MAX_LENGTH = 63
// Mirrors the server's strict bucket name validation (rustfs/rustfs,
// crates/ecstore/src/bucket/utils.rs: check_bucket_name_common) so the form
// rejects a name before the request instead of surfacing a generic server error.
const UPPERCASE_BUCKET_NAME_PATTERN = /[A-Z]/
// Whitespace and invisible formatting characters survive trim(), so a pasted name looks
// correct while the server still rejects it. Flag them before the request is sent.
// Covers Unicode format characters (soft hyphen, zero-width space/joiners, bidi marks and
// isolates, word joiner, invisible operators) plus the combining grapheme joiner.
const INVISIBLE_BUCKET_NAME_PATTERN = /[\s\u00ad\u034f\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069]/
const INVALID_BUCKET_NAME_CHARACTER_PATTERN = /[^a-z0-9.-]/
const BUCKET_NAME_EDGE_PATTERN = /^[a-z0-9][\s\S]*[a-z0-9]$/
const INVALID_BUCKET_NAME_SEQUENCE_PATTERN = /\.\.|\.-|-\./
const IP_ADDRESS_PATTERN = /^(\d+\.){3}\d+$/
const RESERVED_BUCKET_NAMES = new Set(["rustfs"])

export function getBucketNameError(name: string): string | null {
  const trimmedName = name.trim()

  if (INVISIBLE_BUCKET_NAME_PATTERN.test(trimmedName)) {
    return "Bucket names cannot contain spaces or invisible characters"
  }

  if (trimmedName.length < BUCKET_NAME_MIN_LENGTH || trimmedName.length > BUCKET_NAME_MAX_LENGTH) {
    return "Bucket names must be 3-63 characters long"
  }

  if (UPPERCASE_BUCKET_NAME_PATTERN.test(trimmedName)) {
    return "Bucket names must not contain uppercase letters"
  }

  if (INVALID_BUCKET_NAME_CHARACTER_PATTERN.test(trimmedName)) {
    return "Bucket names can only contain lowercase letters, numbers, periods, and hyphens"
  }

  if (!BUCKET_NAME_EDGE_PATTERN.test(trimmedName)) {
    return "Bucket names must start and end with a lowercase letter or number"
  }

  if (INVALID_BUCKET_NAME_SEQUENCE_PATTERN.test(trimmedName)) {
    return "Bucket names must not contain consecutive periods or a period next to a hyphen"
  }

  if (IP_ADDRESS_PATTERN.test(trimmedName)) {
    return "Bucket names must not look like an IP address"
  }

  if (RESERVED_BUCKET_NAMES.has(trimmedName)) {
    return "Bucket name is reserved"
  }

  return null
}

export function getOptionalBucketNameError(name: string): string | null {
  if (!name.trim()) {
    return null
  }

  return getBucketNameError(name)
}

export function isBucketNameValid(name: string): boolean {
  return getBucketNameError(name) === null
}
