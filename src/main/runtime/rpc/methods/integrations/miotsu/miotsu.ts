import { defineMethod } from '../../../core'
import { miotsuSelectionOf as selectionOf } from './miotsu-selection'
import { getMiotsuConnectionService } from '../../../../../miotsu/credentials/miotsu-service'
import { notifyMiotsuPushConnectionChanged } from '../../../../../miotsu/push/miotsu-push-runtime'
import { getMiotsuIssueService } from '../../../../../miotsu/issues/miotsu-issue-service'
import { getMiotsuIssueWriteService } from '../../../../../miotsu/issues/writes/miotsu-issue-write-service'
import {
  MiotsuConnect,
  MiotsuIssueComment,
  MiotsuIssueComments,
  MiotsuIssueContext,
  MiotsuIssueCreate,
  MiotsuIssueGet,
  MiotsuIssueLinkPullRequest,
  MiotsuIssueList,
  MiotsuIssueSearch,
  MiotsuIssueTransition,
  MiotsuIssueUnlinkPullRequest,
  MiotsuProjectGet,
  MiotsuProjectList,
  MiotsuSelection,
  MiotsuStatus
} from '../../../../../../shared/rpc-contract/miotsu/miotsu-params'
import { MIOTSU_OBJECTIVE_METHODS } from './miotsu-objective-methods'
import { MIOTSU_PUSH_METHODS } from './miotsu-push-methods'

/** Miotsu's credential and read surface for the CLI, agents, mobile and remote hosts. */
export const MIOTSU_METHODS = [
  defineMethod({
    name: 'miotsu.connect',
    permission: 'accounts-admin',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuConnect,
    handler: async (params) => {
      const result = await getMiotsuConnectionService().connect({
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
      if (result.ok) {
        notifyMiotsuPushConnectionChanged(result.status)
      }
      return result
    }
  }),
  defineMethod({
    name: 'miotsu.status',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuStatus,
    handler: async (params) =>
      getMiotsuConnectionService().status(
        params?.account === undefined ? {} : { account: params.account }
      )
  }),
  defineMethod({
    name: 'miotsu.disconnect',
    permission: 'accounts-admin',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuSelection,
    handler: async (params) => {
      const result = await getMiotsuConnectionService().disconnect({
        ...(params?.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params?.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params?.account === undefined ? {} : { account: params.account })
      })
      if (result.ok) {
        notifyMiotsuPushConnectionChanged()
      }
      return result
    }
  }),
  defineMethod({
    name: 'miotsu.verify',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuSelection,
    handler: async (params) => {
      const selection = {
        ...(params?.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params?.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params?.account === undefined ? {} : { account: params.account })
      }
      const result = await getMiotsuConnectionService().verify(selection)
      if (result.ok) {
        notifyMiotsuPushConnectionChanged(result.verification.status)
      }
      return result
    }
  }),
  defineMethod({
    name: 'miotsu.issue.get',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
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
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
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
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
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
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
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
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuIssueContext,
    handler: async (params) =>
      getMiotsuIssueService().getContext({
        issue: params.issue,
        ...(params.project === undefined ? {} : { project: params.project }),
        ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.issue.create',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuIssueCreate,
    handler: async (params) =>
      getMiotsuIssueWriteService().createIssue({
        project: params.project,
        title: params.title,
        ...(params.description === undefined ? {} : { description: params.description }),
        ...(params.stateId === undefined ? {} : { stateId: params.stateId }),
        ...(params.assigneeUserId === undefined ? {} : { assigneeUserId: params.assigneeUserId }),
        ...(params.priority === undefined ? {} : { priority: params.priority }),
        ...(params.parentId === undefined ? {} : { parentId: params.parentId }),
        ...(params.labelIds === undefined ? {} : { labelIds: params.labelIds }),
        ...(params.idempotencyKey === undefined ? {} : { idempotencyKey: params.idempotencyKey }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.issue.comment',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuIssueComment,
    handler: async (params) =>
      getMiotsuIssueWriteService().createComment({
        issue: params.issue,
        body: params.body,
        ...(params.replyToId === undefined ? {} : { replyToId: params.replyToId }),
        ...(params.idempotencyKey === undefined ? {} : { idempotencyKey: params.idempotencyKey }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.issue.transition',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuIssueTransition,
    handler: async (params) =>
      getMiotsuIssueWriteService().transitionIssue({
        issue: params.issue,
        toStateId: params.toStateId,
        ...(params.comment === undefined ? {} : { comment: params.comment }),
        ...(params.version === undefined ? {} : { version: params.version }),
        ...(params.ifMatch === undefined ? {} : { ifMatch: params.ifMatch }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.issue.linkPr',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuIssueLinkPullRequest,
    handler: async (params) =>
      getMiotsuIssueWriteService().linkPullRequest({
        issue: params.issue,
        url: params.url,
        ...(params.title === undefined ? {} : { title: params.title }),
        ...(params.provider === undefined ? {} : { provider: params.provider }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.issue.unlinkPr',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuIssueUnlinkPullRequest,
    handler: async (params) =>
      getMiotsuIssueWriteService().unlinkPullRequest({
        issue: params.issue,
        linkId: params.linkId,
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.projects.list',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuProjectList,
    handler: async (params) =>
      getMiotsuIssueService().listProjects({
        ...(params.limit === undefined ? {} : { limit: params.limit }),
        ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
        ...(params.maxPages === undefined ? {} : { maxPages: params.maxPages }),
        ...(params.maxItems === undefined ? {} : { maxItems: params.maxItems }),
        ...selectionOf(params)
      })
  }),
  defineMethod({
    name: 'miotsu.projects.get',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: MiotsuProjectGet,
    handler: async (params) =>
      getMiotsuIssueService().getProject({
        project: params.project,
        ...selectionOf(params)
      })
  }),
  ...MIOTSU_OBJECTIVE_METHODS,
  ...MIOTSU_PUSH_METHODS
]
