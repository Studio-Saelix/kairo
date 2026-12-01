import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalBoolean, OptionalString, requiredString } from '../rpc-param-primitives'

const OptionalPositiveInteger = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
    )
    .pipe(z.union([z.number(), z.undefined()]))
    .optional()
)

const selectionFields = {
  installationId: OptionalString,
  apiOrigin: OptionalString,
  account: OptionalString
}

const pageFields = {
  limit: OptionalPositiveInteger,
  cursor: OptionalString,
  maxPages: OptionalPositiveInteger,
  maxItems: OptionalPositiveInteger
}

export const MiotsuConnect = lazyZodSchema(() =>
  z.object({
    baseUrl: requiredString('Miotsu URL is required'),
    token: requiredString('Miotsu token is required'),
    account: OptionalString,
    expiresAt: OptionalString,
    allowLoopbackHttp: OptionalBoolean,
    confirmApiOrigin: OptionalBoolean,
    confirmAuthentication: OptionalBoolean
  })
)

export const MiotsuStatus = lazyZodSchema(() =>
  z
    .object({
      account: OptionalString
    })
    .optional()
)

export const MiotsuSelection = lazyZodSchema(() =>
  z
    .object({
      installationId: OptionalString,
      apiOrigin: OptionalString,
      account: OptionalString
    })
    .optional()
)

export const MiotsuIssueGet = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    ...selectionFields
  })
)

export const MiotsuIssueList = lazyZodSchema(() =>
  z.object({
    project: requiredString('A Miotsu project route reference is required'),
    stateId: OptionalString,
    assigneeUserId: OptionalString,
    labelId: OptionalString,
    parentId: OptionalString,
    priority: OptionalString,
    createdSince: OptionalString,
    updatedSince: OptionalString,
    includeArchived: OptionalBoolean,
    ...pageFields,
    ...selectionFields
  })
)

export const MiotsuIssueSearch = lazyZodSchema(() =>
  z.object({
    project: requiredString('A Miotsu project route reference is required'),
    query: requiredString('A Miotsu search query is required'),
    stateId: OptionalString,
    assigneeUserId: OptionalString,
    includeArchived: OptionalBoolean,
    ...pageFields,
    ...selectionFields
  })
)

export const MiotsuIssueComments = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    createdSince: OptionalString,
    ...pageFields,
    ...selectionFields
  })
)

export const MiotsuIssueContext = lazyZodSchema(() =>
  z.object({
    issue: requiredString('A Miotsu issue id or identifier is required'),
    project: OptionalString,
    ...selectionFields
  })
)
