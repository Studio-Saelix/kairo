import { defineMethod } from '../../../core'
import { getMiotsuConnectionService } from '../../../../../miotsu/credentials/miotsu-service'
import { getMiotsuIssueService } from '../../../../../miotsu/issues/miotsu-issue-service'
import {
  MiotsuConnect,
  MiotsuIssueComments,
  MiotsuIssueContext,
  MiotsuIssueGet,
  MiotsuIssueList,
  MiotsuIssueSearch,
  MiotsuSelection,
  MiotsuStatus
} from '../../../../../../shared/rpc-contract/miotsu/miotsu-params'

/** Miotsu's credential and read surface for the CLI, agents, mobile and remote hosts. */
export const MIOTSU_METHODS = [
  defineMethod({
    name: 'miotsu.connect',
    permission: 'accounts-admin',
    params: MiotsuConnect,
    handler: async (params) =>
      getMiotsuConnectionService().connect({
        baseUrl: params.baseUrl.trim(),
        token: params.token,
        ...(params.account === undefined ? {} : { account: params.account }),
        ...(params.expiresAt === undefined ? {} : { expiresAt: params.expiresAt }),
        ...(params.allowLoopbackHttp === undefined
          ? {}
          : { allowLoopbackHttp: params.allowLoopbackHttp }),
        ...(params.confirmApiOrigin === undefined
          ? {}
          : { confirmApiOrigin: params.confirmApiOrigin }),
        ...(params.confirmAuthentication === undefined
          ? {}
          : { confirmAuthentication: params.confirmAuthentication })
      })
  }),
  defineMethod({
    name: 'miotsu.status',
    permission: 'workspace',
    params: MiotsuStatus,
    handler: async (params) =>
      getMiotsuConnectionService().status(
        params?.account === undefined ? {} : { account: params.account }
      )
  }),
  defineMethod({
    name: 'miotsu.disconnect',
    permission: 'accounts-admin',
    params: MiotsuSelection,
    handler: async (params) =>
      getMiotsuConnectionService().disconnect({
        ...(params?.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params?.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params?.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.verify',
    permission: 'workspace',
    params: MiotsuSelection,
    handler: async (params) =>
      getMiotsuConnectionService().verify({
        ...(params?.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params?.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params?.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.issue.get',
    permission: 'workspace',
    params: MiotsuIssueGet,
    handler: async (params) =>
      getMiotsuIssueService().getIssue({
        issue: params.issue,
        ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.issue.list',
    permission: 'workspace',
    params: MiotsuIssueList,
    handler: async (params) =>
      getMiotsuIssueService().listIssues({
        project: params.project,
        filters: {
          ...(params.stateId === undefined ? {} : { stateId: params.stateId }),
          ...(params.assigneeUserId === undefined ? {} : { assigneeUserId: params.assigneeUserId }),
          ...(params.labelId === undefined ? {} : { labelId: params.labelId }),
          ...(params.parentId === undefined ? {} : { parentId: params.parentId }),
          ...(params.priority === undefined ? {} : { priority: params.priority }),
          ...(params.createdSince === undefined ? {} : { createdSince: params.createdSince }),
          ...(params.updatedSince === undefined ? {} : { updatedSince: params.updatedSince }),
          ...(params.includeArchived === undefined
            ? {}
            : { includeArchived: params.includeArchived })
        },
        ...(params.limit === undefined ? {} : { limit: params.limit }),
        ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
        ...(params.maxPages === undefined ? {} : { maxPages: params.maxPages }),
        ...(params.maxItems === undefined ? {} : { maxItems: params.maxItems }),
        ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.issue.search',
    permission: 'workspace',
    params: MiotsuIssueSearch,
    handler: async (params) =>
      getMiotsuIssueService().searchIssues({
        project: params.project,
        query: params.query,
        ...(params.stateId === undefined ? {} : { stateId: params.stateId }),
        ...(params.assigneeUserId === undefined ? {} : { assigneeUserId: params.assigneeUserId }),
        ...(params.includeArchived === undefined
          ? {}
          : { includeArchived: params.includeArchived }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
        ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
        ...(params.maxPages === undefined ? {} : { maxPages: params.maxPages }),
        ...(params.maxItems === undefined ? {} : { maxItems: params.maxItems }),
        ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.issue.comments',
    permission: 'workspace',
    params: MiotsuIssueComments,
    handler: async (params) =>
      getMiotsuIssueService().listComments({
        issue: params.issue,
        ...(params.createdSince === undefined ? {} : { createdSince: params.createdSince }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
        ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
        ...(params.maxPages === undefined ? {} : { maxPages: params.maxPages }),
        ...(params.maxItems === undefined ? {} : { maxItems: params.maxItems }),
        ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.issue.context',
    permission: 'workspace',
    params: MiotsuIssueContext,
    handler: async (params) =>
      getMiotsuIssueService().getContext({
        issue: params.issue,
        ...(params.project === undefined ? {} : { project: params.project }),
        ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params.account === undefined ? {} : { account: params.account })
      })
  })
]
