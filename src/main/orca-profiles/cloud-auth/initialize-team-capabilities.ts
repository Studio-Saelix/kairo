import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_HOSTED_CLOUD_CONFIGURED } from '../../../shared/orca-cloud-policy'
import { readStoredTeamPolicySession } from '../cloud-session/profile-cloud-session-store'
import { initializeManagedPolicy } from '../managed-policy/managed-policy-state'
import { initializeActiveTeamProfile } from './active-team-capabilities'

export async function initializeTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary
): Promise<void> {
  await initializeManagedPolicy()
  const finish = initializeActiveTeamProfile(userDataPath, profile)
  if (!ORCA_HOSTED_CLOUD_CONFIGURED) {
    // A saved Kairo Cloud team policy must not govern Kairo's local features.
    finish(undefined)
    return
  }
  if (profile.cloud) {
    finish(await readStoredTeamPolicySession(profile.id, userDataPath))
  }
}
