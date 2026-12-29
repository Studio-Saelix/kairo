import type { CloudStatus } from './cloud-status.js'

const label = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')

export function formatCloudMetrics(status: CloudStatus): string {
  const { queue, webhooks, hosts, artifacts } = status
  const lines: string[] = []
  const metric = (name: string, value: number | null | undefined, type = 'gauge') => {
    if (value == null) {
      return
    }
    lines.push(`# TYPE kairo_${name} ${type}`, `kairo_${name} ${value}`)
  }
  metric('ready', Number(status.ready))
  metric('migration_version', status.migrationVersion)
  metric('uptime_seconds', status.uptimeSeconds)
  lines.push(
    '# TYPE kairo_build_info gauge',
    `kairo_build_info{version="${label(status.version)}"} 1`
  )
  metric('delivery_queued', queue?.queued)
  metric('delivery_received', queue?.received)
  metric('delivery_done', queue?.done)
  metric('delivery_expired', queue?.expired)
  metric('delivery_oldest_seconds', queue?.oldestQueuedSeconds)
  metric('delivery_blocked_conversations', queue?.blockedConversations)
  metric('webhook_accepted_total', webhooks.accepted, 'counter')
  lines.push('# TYPE kairo_webhook_rejected_total counter')
  for (const [reason, value] of Object.entries(webhooks.rejected)) {
    lines.push(`kairo_webhook_rejected_total{reason="${label(reason)}"} ${value}`)
  }
  metric('webhook_rejected_last_hour', webhooks.rejectedLastHour)
  metric(
    'webhook_last_accepted_timestamp_seconds',
    webhooks.lastAcceptedAt === null ? null : Date.parse(webhooks.lastAcceptedAt) / 1_000
  )
  metric('hosts_total', hosts?.total)
  metric('hosts_polling', hosts?.polling)
  metric('hosts_newest_hello_seconds', hosts?.newestHelloSeconds)
  metric('hosts_oldest_poll_seconds', hosts?.oldestPollSeconds)
  metric('artifacts_count', artifacts?.count)
  metric('artifacts_bytes', artifacts?.bytes)
  return `${lines.join('\n')}\n`
}
