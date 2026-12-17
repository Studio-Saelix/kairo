/** The host forgets the email at an explicit sign-out; its links still record their account. */
export function linkedTo(
  owners: (string | null)[],
  hostEmail: string | undefined,
  own: { userId: string; email: string } | null
): { email: string | null } | null {
  const known = owners.filter((owner): owner is string => owner !== null)
  if (owners.length === 0) {
    return null
  }
  if (hostEmail) {
    return { email: hostEmail }
  }
  if (known.length === 0) {
    return null
  }
  return own && known.every((owner) => owner === own.userId)
    ? { email: own.email }
    : { email: null }
}
