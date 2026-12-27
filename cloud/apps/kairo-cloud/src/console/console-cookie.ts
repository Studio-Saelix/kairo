export const CONSOLE_COOKIE = '__Host-kairo-console'

export function cookieValue(header: string | undefined, name: string): string | null {
  const part = header
    ?.split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${name}=`))
  if (!part) {
    return null
  }
  try {
    return decodeURIComponent(part.slice(name.length + 1))
  } catch {
    return null
  }
}
