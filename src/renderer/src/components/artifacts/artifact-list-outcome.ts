import type { ArtifactCloudOperation } from '../../../../shared/artifacts/artifacts'

/** An artifacts service this build does not ship is not a sign-in problem. */
export type ArtifactListOutcome = 'ok' | 'service-unavailable' | 'sign-in-required'

export function classifyArtifactListResult(
  status: ArtifactCloudOperation<unknown>['status']
): ArtifactListOutcome {
  if (status === 'ok') {
    return 'ok'
  }
  return status === 'unconfigured' ? 'service-unavailable' : 'sign-in-required'
}
