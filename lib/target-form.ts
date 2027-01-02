export function getTargetNameError(name: string, t: (key: string) => string): string {
  if (!name) {
    return t("Please enter name")
  }
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    return `${t("Please enter name")} (A-Z,0-9,_)`
  }
  return ""
}

export function buildTargetKeyValues(
  config: Record<string, string | number | null | undefined>,
): Array<{ key: string; value: string }> {
  return Object.entries(config).flatMap(([key, value]) => {
    if (value === null || value === undefined) return []
    const serialized = String(value)
    if (serialized.trim() === "") return []
    return [{ key, value: serialized }]
  })
}

// Mirrors the secret fields of the five built-in providers exposed by these forms.
const targetSecrets = new Set([
  "sasl_password",
  "password",
  "token",
  "credentials_file",
  "tls_client_key",
  "tls_client_cert",
  "client_key",
  "client_cert",
  "auth_token",
])

export function isTargetSecret(key: string) {
  return targetSecrets.has(key)
}

export function targetErrorMessage(error: unknown, fallback: string, t: (key: string) => string) {
  if (error && typeof error === "object" && "status" in error) {
    if (error.status === 409) return t("Configuration changed. Refresh and try again.")
    if (error.status === 403) return t("Access Denied")
  }
  // A failed broker connection can include credentials or connection details.
  return fallback
}
