import { adminEndpoint } from "./admin-endpoint"

/** Keep an installation's reverse-proxy prefix when selecting the v4 permissions route. */
export function permissionEndpoint(apiBase: string): string {
  return adminEndpoint(apiBase, "/v4/account/permissions")
}
