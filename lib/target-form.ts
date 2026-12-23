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
