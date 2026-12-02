// Paths whose segment is a capability, never a diagnostic: the request log keeps the shape only.
// A share id and a grant token must not be findable in logs.
const CAPABILITY_PATH: readonly RegExp[] = [
  /^(\/v1\/skill-shares\/)[^/]+/,
  /^(\/v1\/skill-grants\/)[^/]+/,
  /^(\/skills\/share\/)[^/]+/
]

export function redactSkillRequestPath(path: string): string {
  let redacted = path
  for (const pattern of CAPABILITY_PATH) {
    redacted = redacted.replace(pattern, '$1:id')
  }
  return redacted
}
