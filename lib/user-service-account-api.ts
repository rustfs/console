export function buildListUserServiceAccountsRequest(userName: string) {
  return {
    url: "/list-service-accounts",
    params: { user: userName },
  }
}

export function buildCreateUserServiceAccountRequest(userName: string, data: Record<string, unknown>) {
  return {
    url: "/add-service-account",
    body: {
      ...data,
      targetUser: userName,
    },
  }
}

export function userKeyCreationCapability(owner: string, self: unknown) {
  return owner && owner === self ? "accessKeys.create" : "accessKeys.delegate"
}
