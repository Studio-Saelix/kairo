import type { MiotsuObjectiveStatus } from './miotsu-objective-types'

export type MiotsuObjectiveSelection = Readonly<{
  installationId?: string
  apiOrigin?: string
  account?: string
}>

export type MiotsuObjectiveListFilters = Readonly<{
  status?: MiotsuObjectiveStatus
  updatedSince?: string
  includeClosed?: boolean
  /** Push reset view: every non-terminal objective for the delivery plus terminal ones in window. */
  delivery?: string
  view?: 'reset'
  limit?: number
  cursor?: string
  /** Core page traversal cap; Kairo stops rather than looping a repeated cursor. */
  maxPages?: number
  maxItems?: number
}>

export type MiotsuObjectiveConnectionIdentity = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>
