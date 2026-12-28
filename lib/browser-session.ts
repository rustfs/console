import { isValidCredentials, type StoredSession } from "./auth-session"

type Scope = { key: string; targets?: string }

function parse(value: string | null): StoredSession | undefined {
  if (value) {
    try {
      return JSON.parse(value)
    } catch {
      return undefined
    }
  }
}

function isOidc(record?: StoredSession) {
  // Existing installations only marked these sessions with the logout handle.
  return record?.oidc === true || typeof record?.logoutToken === "string"
}

function tabRecord(key: string) {
  try {
    return window.sessionStorage.getItem(key)
  } catch {
    return null
  }
}

export function sessionStorageFor(scope: Scope) {
  return {
    getItem(key: string) {
      const tab = tabRecord(key)
      const persistent = localStorage.getItem(key)
      const saved = parse(persistent)
      if (!persistent || !saved || !isOidc(saved)) return tab ?? persistent

      // Move a legacy session once, without replacing an already active tab.
      // A blocked sessionStorage must not retain a persistent credential.
      if (localStorage.getItem(key) !== persistent) return tab
      localStorage.removeItem(key)
      if (tab || !scope.targets || saved.targets !== scope.targets || !isValidCredentials(saved.credentials)) return tab
      window.sessionStorage.setItem(key, persistent)
      return persistent
    },
    setItem(key: string, value: string) {
      if (isOidc(parse(value))) {
        window.sessionStorage.setItem(key, value)
      } else {
        localStorage.setItem(key, value)
        if (tabRecord(key)) window.sessionStorage.removeItem(key)
      }
    },
    removeItem(key: string) {
      if (tabRecord(key)) window.sessionStorage.removeItem(key)
      else localStorage.removeItem(key)
    },
  }
}

export function clearOidcOnDeploymentChange(previous: Scope, next: Scope) {
  if (previous.key === next.key && previous.targets === next.targets) return
  const current = parse(tabRecord(previous.key))
  if (current && current.targets === previous.targets && isOidc(current)) window.sessionStorage.removeItem(previous.key)
}
