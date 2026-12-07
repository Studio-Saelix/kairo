export function miotsuSelectionOf(params: {
  installationId?: string
  apiOrigin?: string
  account?: string
}): { installationId?: string; apiOrigin?: string; account?: string } {
  return {
    ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
    ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
    ...(params.account === undefined ? {} : { account: params.account })
  }
}
