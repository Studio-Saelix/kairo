import type { PushNotification } from '@orca-cloud/push-contract/send-messages'

const GENERAL_BODIES = {
  finished: 'New reply. Open Kairo to view.',
  'needs-input': 'An agent needs your attention. Open Kairo to view.'
}

// What may be saved of an alert. The host's text can quote a chat, and its IDs name folders,
// automations and servers, while a storage restore can bring back anything ever written. So those stay
// in memory, and an alert that outlives its shard's memory goes out as this.
export function savedNotification(notification: PushNotification): PushNotification {
  const { notificationSeq, notificationEpoch, source, sound, kind, agentState } = notification
  return {
    notificationSeq,
    notificationEpoch,
    source,
    ...(sound !== undefined && { sound }),
    ...(kind && { kind }),
    agentState,
    title: 'Kairo',
    body: agentState ? GENERAL_BODIES[agentState] : 'New notification. Open Kairo to view.'
  }
}
