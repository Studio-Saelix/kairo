import { defineMethod } from '../../../core'

/** Push health for the settings card on this host and on remote hosts. It carries no token. */
export const MIOTSU_PUSH_METHODS = [
  defineMethod({
    name: 'miotsu.push.status',
    permission: 'workspace',
    callers: { phone: 'refused', teammate: 'refused' },
    share: 'not-shared',
    params: null,
    handler: async () => {
      const { getMiotsuPushService } =
        await import('../../../../../miotsu/push/miotsu-push-runtime')
      const push = getMiotsuPushService()
      return push === null
        ? {
            ok: true,
            status: {
              deliveryId: 'kairo-unavailable',
              displayName: 'Kairo desktop',
              state: 'disabled',
              connection: null,
              message: null,
              cursor: null,
              lastEventAt: null,
              lastRegisteredAt: null,
              builds: [],
              received: []
            }
          }
        : { ok: true, status: await push.status() }
    }
  })
]
