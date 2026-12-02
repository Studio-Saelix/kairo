import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const MIOTSU_HANDLER_GROUP: HandlerGroup = {
  name: 'miotsu',
  keys: [
    'miotsu connect',
    'miotsu status',
    'miotsu disconnect',
    'miotsu verify',
    'miotsu issue get',
    'miotsu issue list',
    'miotsu issue search',
    'miotsu issue comments',
    'miotsu issue context',
    'miotsu issue create',
    'miotsu issue comment',
    'miotsu issue transition',
    'miotsu issue link-pr',
    'miotsu issue unlink-pr',
    'miotsu objective list',
    'miotsu objective read',
    'miotsu objective claim',
    'miotsu objective start',
    'miotsu objective status',
    'miotsu objective complete',
    'miotsu objective evidence',
    'miotsu objective cancel-claim',
    'miotsu objective release',
    'miotsu objective fail',
    'miotsu objective sync'
  ],
  load: async () => (await import('./miotsu.js')).MIOTSU_HANDLERS
}
