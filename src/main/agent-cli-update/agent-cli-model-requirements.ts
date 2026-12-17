// The CLI version each model needs, read from this repository's tracked list at most hourly.

import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../network/http-client'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import type {
  AgentCliModelRequirement,
  AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import { AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED } from '../../shared/application-external-services-policy'
import { KAIRO_AGENT_MODEL_REQUIREMENTS_FEED_URL } from '../../shared/content-feeds/kairo-content-feeds'
import { fetchKairoContentFeedJson } from '../content-feeds/fetch-kairo-content-feed'
import bundled from './agent-cli-model-requirements.json'
import { createAgentCliCachedLookup } from './agent-cli-cached-lookup'

const LIST_TIMEOUT_MS = 10_000
const ON_DEMAND_TTL_MS = 5 * 60_000

// Agents an older app doesn't know are kept here and skipped on lookup, so the file can grow.
const listSchema = lazyZodSchema(() =>
  z
    .object({
      models: z
        .array(
          z
            .object({
              agent: z.string().min(1).max(64),
              id: z.string().min(1).max(200),
              name: z.string().min(1).max(200),
              minVersion: z.string().regex(/^\d+\.\d+\.\d+$/)
            })
            .strict()
        )
        .max(1000)
    })
    .strict()
)
export type AgentCliModelRequirementList = z.infer<typeof listSchema>

const BUNDLED_LIST = listSchema.parse(bundled)
let lastInvalidatedSignature = JSON.stringify(BUNDLED_LIST)

async function fetchList(): Promise<AgentCliModelRequirementList> {
  // Without a configured feed the bundled list is the only source and no request is made.
  if (!AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED) {
    return BUNDLED_LIST
  }
  const json = await fetchKairoContentFeedJson(KAIRO_AGENT_MODEL_REQUIREMENTS_FEED_URL, {
    fetchImpl: (url, init) => getMainHttpClient().fetch(url, init),
    timeoutMs: LIST_TIMEOUT_MS
  })
  return listSchema.parse(json)
}

const readPublishedList = createAgentCliCachedLookup('model list', fetchList)

/** The published list, else the one this build shipped with. */
async function currentList(): Promise<AgentCliModelRequirementList> {
  return (await readPublishedList()) ?? BUNDLED_LIST
}

export async function refreshModelRequirementsOnDemand(): Promise<{
  list: AgentCliModelRequirementList
  changed: boolean
}> {
  const list = (await readPublishedList({ onDemandTtlMs: ON_DEMAND_TTL_MS })) ?? BUNDLED_LIST
  const signature = JSON.stringify(list)
  const changed = signature !== lastInvalidatedSignature
  lastInvalidatedSignature = signature
  return { list, changed }
}

export const splitModelsNeedingCliUpdate = (
  list: AgentCliModelRequirementList,
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
): { reachable: AgentCliModelRequirement[]; channelLagged: AgentCliModelRequirement[] } => {
  const reachable: AgentCliModelRequirement[] = []
  const channelLagged: AgentCliModelRequirement[] = []
  for (const { agent: a, id, name, minVersion } of list.models) {
    if (a === agent && compareAppVersions(installed, minVersion) < 0) {
      ;(compareAppVersions(latest, minVersion) >= 0 ? reachable : channelLagged).push({
        id,
        name,
        minVersion
      })
    }
  }
  return { reachable, channelLagged }
}

export const modelsNeedingCliUpdate = (
  list: AgentCliModelRequirementList,
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
): AgentCliModelRequirement[] =>
  splitModelsNeedingCliUpdate(list, agent, installed, latest).reachable

export const readModelsNeedingCliUpdate = async (
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
) => modelsNeedingCliUpdate(await currentList(), agent, installed, latest)

export const readSplitModelsNeedingCliUpdate = async (
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string,
  list?: AgentCliModelRequirementList
) => splitModelsNeedingCliUpdate(list ?? (await currentList()), agent, installed, latest)
