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

const REFRESH_MS = 60 * 60_000
const LIST_TIMEOUT_MS = 10_000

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

let fetched: { list: AgentCliModelRequirementList | null; at: number } | null = null
let lookup: Promise<void> | null = null

async function fetchList(): Promise<AgentCliModelRequirementList> {
  const json = await fetchKairoContentFeedJson(KAIRO_AGENT_MODEL_REQUIREMENTS_FEED_URL, {
    fetchImpl: (url, init) => getMainHttpClient().fetch(url, init),
    timeoutMs: LIST_TIMEOUT_MS
  })
  return listSchema.parse(json)
}

/** The published list, else the one this build shipped with. */
async function currentList(): Promise<AgentCliModelRequirementList> {
  if (!AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED) {
    return BUNDLED_LIST
  }
  if (!fetched || Date.now() - fetched.at >= REFRESH_MS) {
    lookup ??= fetchList()
      .then((list) => {
        fetched = { list, at: Date.now() }
      })
      .catch((error: unknown) => {
        // Waits out the hour on the last good list, so an offline host isn't asked on every check.
        fetched = { list: fetched?.list ?? null, at: Date.now() }
        console.warn('[agent-cli-update] model list lookup failed:', error)
      })
      .finally(() => {
        lookup = null
      })
    await lookup
  }
  return fetched?.list ?? BUNDLED_LIST
}

/** Models `installed` is too old for that `latest` brings, in list order (newest first). */
export function modelsNeedingCliUpdate(
  list: AgentCliModelRequirementList,
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
): AgentCliModelRequirement[] {
  return list.models
    .filter(
      (model) =>
        model.agent === agent &&
        compareAppVersions(installed, model.minVersion) < 0 &&
        compareAppVersions(latest, model.minVersion) >= 0
    )
    .map(({ id, name, minVersion }) => ({ id, name, minVersion }))
}

export async function readModelsNeedingCliUpdate(
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
): Promise<AgentCliModelRequirement[]> {
  return modelsNeedingCliUpdate(await currentList(), agent, installed, latest)
}

export function resetAgentCliModelRequirementsForTests(): void {
  fetched = null
  lookup = null
}
