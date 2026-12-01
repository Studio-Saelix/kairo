import type { TaskProvider } from '../../../src/shared/work-items/task-providers'

/** Miotsu has no mobile issue reader yet, so it stays out of the mobile provider union. */
const MOBILE_UNSUPPORTED_TASK_PROVIDERS = ['miotsu'] as const satisfies readonly TaskProvider[]

export type MobileTaskProvider = Exclude<
  TaskProvider,
  (typeof MOBILE_UNSUPPORTED_TASK_PROVIDERS)[number]
>

export function isMobileTaskProvider(provider: TaskProvider): provider is MobileTaskProvider {
  return !MOBILE_UNSUPPORTED_TASK_PROVIDERS.some((unsupported) => unsupported === provider)
}

export function toMobileTaskProviders(providers: readonly TaskProvider[]): MobileTaskProvider[] {
  return providers.filter(isMobileTaskProvider)
}

export function resolveMobileTaskProvider(
  preferred: TaskProvider | null | undefined,
  visibleProviders: readonly MobileTaskProvider[]
): MobileTaskProvider {
  return preferred && isMobileTaskProvider(preferred) && visibleProviders.includes(preferred)
    ? preferred
    : (visibleProviders[0] ?? 'github')
}
