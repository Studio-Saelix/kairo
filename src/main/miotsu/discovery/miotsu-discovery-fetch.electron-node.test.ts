import { execFile } from 'node:child_process'
import http from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
let server: http.Server | undefined

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = undefined
  }
})

describe('Miotsu discovery under Electron Node', () => {
  it(
    'fetches a manifest without a fractional AbortSignal.timeout RangeError',
    async () => {
      let manifestRequests = 0
      server = http.createServer((_request, response) => {
        manifestRequests += 1
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        response.end('{}')
      })
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('server is not listening on a port')
      }

      const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-electron-'))
      try {
        const bundle = join(directory, 'miotsu-discovery-fetch.mjs')
        await build({
          entryPoints: [join(import.meta.dirname, 'miotsu-discovery-fetch.ts')],
          outfile: bundle,
          bundle: true,
          platform: 'node',
          format: 'esm',
          target: 'node24',
          logLevel: 'silent'
        })
        const runner = join(directory, 'runner.mjs')
        await writeFile(
          runner,
          [
            "import { fetchMiotsuManifest } from './miotsu-discovery-fetch.mjs'",
            'const result = await fetchMiotsuManifest({',
            '  baseUrl: process.argv[2],',
            '  allowLoopbackHttp: true',
            '})',
            'console.log(JSON.stringify(result))'
          ].join('\n')
        )

        const { stdout } = await execFileAsync(
          electronBinaryPath(),
          [runner, `http://127.0.0.1:${address.port}`],
          {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            timeout: 30_000,
            maxBuffer: 1024 * 1024
          }
        )

        const result: unknown = JSON.parse(stdout.trim().split('\n').at(-1) ?? '')
        expect(result).toMatchObject({ ok: true })
        expect(manifestRequests).toBe(1)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
    /* Electron cold start and bundling can exceed the default test timeout. */ 45_000
  )
})

function electronBinaryPath(): string {
  const value: unknown = createRequire(import.meta.url)('electron')
  if (typeof value !== 'string') {
    throw new Error('electron did not resolve to an executable path')
  }
  return value
}
