import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { z } from 'zod'

// `pnpm build:console` writes here; src/console and dist/console both sit two levels below the app.
const CLIENT_DIR = new URL('../../dist/console-client/', import.meta.url)

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2'
}

const ManifestSchema = z.object({
  script: z.string(),
  stylesheet: z.string(),
  files: z.array(z.string())
})

export type ConsoleAsset = Readonly<{ body: Uint8Array<ArrayBuffer>; contentType: string }>

export type ConsoleAssets = Readonly<{
  scriptPath: string
  stylesheetPath: string
  files: ReadonlyMap<string, ConsoleAsset>
}>

/** The console's own font, for the sign-in pages. None while the console isn't built. */
export function consoleFontPath(): string | null {
  try {
    const { files } = readManifest()
    const font = files.find((name) => extname(name) === '.woff2')
    return font === undefined ? null : `/admin/assets/${font}`
  } catch {
    return null
  }
}

const readManifest = (): z.infer<typeof ManifestSchema> =>
  ManifestSchema.parse(JSON.parse(readFileSync(new URL('manifest.json', CLIENT_DIR), 'utf8')))

export function loadConsoleAssets(): ConsoleAssets {
  let manifest: z.infer<typeof ManifestSchema>
  try {
    manifest = readManifest()
  } catch (caught) {
    throw new Error('The console client is not built. Run `pnpm build:console`.', { cause: caught })
  }
  const files = new Map<string, ConsoleAsset>()
  for (const name of manifest.files) {
    const contentType = CONTENT_TYPES[extname(name)]
    if (contentType === undefined) {
      throw new Error(`Unexpected console asset ${name}`)
    }
    files.set(name, { body: new Uint8Array(readFileSync(new URL(name, CLIENT_DIR))), contentType })
  }
  return {
    scriptPath: `/admin/assets/${manifest.script}`,
    stylesheetPath: `/admin/assets/${manifest.stylesheet}`,
    files
  }
}
