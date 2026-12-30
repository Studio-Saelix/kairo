import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../../scripts/watchdog.mjs', import.meta.url))

it('reports failures, dedupes notifications across runs, and recovers when data is available', async () => {
  let ready = true
  let queueAge: number | null = null
  let pollAge: number | null = null
  let rejected = 0
  let notifyStatus = 204
  const paths: string[] = []
  const notificationRequests: { method: string | undefined; contentType: string | undefined }[] = []
  const notifications: unknown[] = []
  const server = createServer(async (request, response) => {
    paths.push(request.url ?? '')
    if (request.url === '/alerts') {
      notificationRequests.push({
        method: request.method,
        contentType: request.headers['content-type']
      })
      request.setEncoding('utf8')
      let body = ''
      for await (const part of request) {
        body += part
      }
      if (notifyStatus === 204) {
        notifications.push(JSON.parse(body))
      }
      response.writeHead(notifyStatus).end()
      return
    }
    const payload =
      request.url === '/readyz'
        ? { ready }
        : {
            ready,
            queue: { oldestQueuedSeconds: queueAge },
            hosts: { oldestPollSeconds: pollAge },
            webhooks: { rejectedLastHour: rejected }
          }
    response
      .writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(payload))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const stateDir = await mkdtemp(join(tmpdir(), 'kairo-watchdog-'))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const check = async (options: NodeJS.ProcessEnv = {}) => {
    const result = await run(process.execPath, [script], {
      env: {
        WATCHDOG_BASE_URL: baseUrl,
        WATCHDOG_STATE_DIR: stateDir,
        ALERT_WEBHOOK_URL: `${baseUrl}/alerts`,
        ...options
      }
    }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error: { code: number; stdout: string; stderr: string }) => error
    )
    expect(result.stderr).toBe('')
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    return { code: result.code, log: JSON.parse(result.stdout) }
  }

  try {
    expect(await check({ ALERT_WEBHOOK_URL: '' })).toMatchObject({
      code: 0,
      log: { ok: true, notifications: 'disabled' }
    })
    expect(paths.sort()).toEqual(['/readyz', '/status'])
    queueAge = 900
    pollAge = 600
    rejected = 50
    expect((await check()).code).toBe(0)

    queueAge = 901
    pollAge = 601
    rejected = 51
    const warning = await check()
    expect(warning.code).toBe(1)
    expect(warning.log.failures).toEqual({
      queue_age: { seconds: 901, thresholdSeconds: 900 },
      host_silence: { seconds: 601, thresholdSeconds: 600 },
      webhook_rejections: { lastHour: 51, threshold: 50 }
    })
    expect((await check()).code).toBe(1)
    expect(notifications).toHaveLength(3)
    expect(notificationRequests).toEqual(
      Array.from({ length: 3 }, () => ({ method: 'POST', contentType: 'application/json' }))
    )
    expect(notifications).toEqual([
      expect.objectContaining({ fingerprint: 'kairo-cloud.queue_age', status: 'firing' }),
      expect.objectContaining({ fingerprint: 'kairo-cloud.host_silence', status: 'firing' }),
      expect.objectContaining({ fingerprint: 'kairo-cloud.webhook_rejections', status: 'firing' })
    ])

    ready = false
    expect(await check({ ALERT_MAINTENANCE: '1' })).toMatchObject({
      code: 1,
      log: { notifications: 'muted' }
    })
    expect(notifications).toHaveLength(3)
    notifyStatus = 500
    expect(await check()).toMatchObject({
      code: 1,
      log: {
        failures: { unready: { readyzHttp: 503, statusHttp: 503 } },
        notificationErrors: ['kairo-cloud.unready']
      }
    })
    notifyStatus = 204
    expect((await check()).code).toBe(1)
    expect(notifications).toHaveLength(4)
    expect(notifications[3]).toMatchObject({ fingerprint: 'kairo-cloud.unready', status: 'firing' })

    ready = true
    queueAge = null
    pollAge = null
    rejected = 0
    expect((await check()).code).toBe(0)
    expect(notifications.slice(4)).toEqual([
      expect.objectContaining({ fingerprint: 'kairo-cloud.unready', status: 'recovered' }),
      expect.objectContaining({ fingerprint: 'kairo-cloud.queue_age', status: 'recovered' }),
      expect.objectContaining({ fingerprint: 'kairo-cloud.host_silence', status: 'recovered' }),
      expect.objectContaining({
        fingerprint: 'kairo-cloud.webhook_rejections',
        status: 'recovered'
      })
    ])
    expect((await check()).code).toBe(0)
    queueAge = 901
    expect((await check()).code).toBe(1)
    expect(notifications).toHaveLength(8)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(stateDir, { recursive: true, force: true })
  }
})
