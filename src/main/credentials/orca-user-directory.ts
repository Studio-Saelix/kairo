import { mkdir, stat } from 'node:fs/promises'
import { applicationHomePath } from '../../shared/app-lifecycle/identity/application-home'

export function orcaUserDir(): string {
  return applicationHomePath()
}

export async function ensureOrcaUserDir(): Promise<void> {
  const dir = orcaUserDir()
  try {
    await stat(dir)
  } catch {
    await mkdir(dir, { recursive: true })
  }
}
