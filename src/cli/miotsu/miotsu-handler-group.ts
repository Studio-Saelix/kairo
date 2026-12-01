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
    'miotsu issue context'
  ],
  load: async () => (await import('./miotsu.js')).MIOTSU_HANDLERS
}
