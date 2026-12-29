import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const REQUEST_TIMEOUT_MS = 10_000

function thresholdSetting(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === '') {
    return fallback
  }
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value)) {
    throw new Error(`invalid ${name}`)
  }
  return value
}

async function probe(baseUrl, path) {
  let http = null
  try {
    const response = await fetch(new URL(path, baseUrl), {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error'
    })
    http = response.status
    return { http, data: await response.json() }
  } catch {
    return { http, data: null }
  }
}

const isNonnegative = (value) => Number.isFinite(value) && value >= 0
const isAge = (value) => value === null || isNonnegative(value)

async function readConditions() {
  const queueLimit = thresholdSetting('ALERT_QUEUE_AGE_SECONDS', 900)
  const hostLimit = thresholdSetting('ALERT_HOST_SILENCE_SECONDS', 600)
  const rejectionLimit = thresholdSetting('ALERT_REJECTIONS_PER_HOUR', 50)
  const baseUrl = process.env.WATCHDOG_BASE_URL || 'http://app:8080'
  const [readiness, status] = await Promise.all([
    probe(baseUrl, '/readyz'),
    probe(baseUrl, '/status')
  ])
  const queued = status.data?.queue?.oldestQueuedSeconds
  const silent = status.data?.hosts?.oldestPollSeconds
  const rejected = status.data?.webhooks?.rejectedLastHour
  const ready =
    readiness.http === 200 &&
    readiness.data?.ready === true &&
    status.http === 200 &&
    status.data?.ready === true &&
    isAge(queued) &&
    isAge(silent) &&
    isNonnegative(rejected)

  return {
    unready: ready ? null : { readyzHttp: readiness.http, statusHttp: status.http },
    ...(ready && {
      queue_age:
        queued !== null && queued > queueLimit
          ? { seconds: queued, thresholdSeconds: queueLimit }
          : null,
      host_silence:
        silent !== null && silent > hostLimit
          ? { seconds: silent, thresholdSeconds: hostLimit }
          : null,
      webhook_rejections:
        rejected > rejectionLimit ? { lastHour: rejected, threshold: rejectionLimit } : null
    })
  }
}

async function readState(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {}
    }
    throw new Error('watchdog state could not be read')
  }
}

async function notify(url, fingerprint, status, details) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fingerprint, status, message: `${fingerprint} ${status}`, details }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error'
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    return false
  }
}

async function run() {
  const log = { at: new Date().toISOString(), failures: {}, notificationErrors: [] }
  try {
    const webhook = process.env.ALERT_WEBHOOK_URL
    const muted = process.env.ALERT_MAINTENANCE === '1'
    const repeatSeconds = thresholdSetting('ALERT_REPEAT_SECONDS', 3_600)
    const conditions = await readConditions()
    log.failures = Object.fromEntries(
      Object.entries(conditions).filter(([, failure]) => failure !== null)
    )
    log.notifications = muted ? 'muted' : webhook ? 'enabled' : 'disabled'
    if (webhook && !muted) {
      const path = join(process.env.WATCHDOG_STATE_DIR || '/var/lib/kairo/watchdog', 'alerts.json')
      const state = await readState(path)
      for (const [condition, failure] of Object.entries(conditions)) {
        const fingerprint = `kairo-cloud.${condition}`
        const previous = state[condition]
        const at = Date.now()
        const recovering = failure === null
        if (recovering && !previous?.announced) {
          continue
        }
        if (!recovering && previous && at - previous.lastAlertAt < repeatSeconds * 1_000) {
          continue
        }
        if (
          !(await notify(webhook, fingerprint, failure === null ? 'recovered' : 'firing', failure))
        ) {
          log.notificationErrors.push(fingerprint)
          continue
        }
        state[condition] =
          failure === null
            ? { ...previous, announced: false }
            : { announced: true, lastAlertAt: at }
        const temp = `${path}.tmp`
        try {
          await writeFile(temp, JSON.stringify(state), { mode: 0o600 })
          await rename(temp, path)
        } catch {
          throw new Error('watchdog state could not be saved')
        }
      }
    }
  } catch (error) {
    log.error = error.message
  }
  log.ok =
    !log.error && Object.keys(log.failures).length === 0 && log.notificationErrors.length === 0
  console.log(JSON.stringify(log))
  process.exitCode = log.ok ? 0 : 1
}

await run()
