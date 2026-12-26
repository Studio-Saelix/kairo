import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const outdir = `${root}dist/console-client`

rmSync(outdir, { recursive: true, force: true })
mkdirSync(outdir, { recursive: true })

const result = await build({
  absWorkingDir: root,
  entryPoints: { console: 'console-client/console-app.tsx' },
  outdir,
  bundle: true,
  minify: true,
  metafile: true,
  format: 'iife',
  target: 'es2022',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.woff2': 'file' },
  entryNames: '[name]-[hash]',
  assetNames: '[name]-[hash]',
  publicPath: '/admin/assets',
  legalComments: 'eof',
  logLevel: 'warning'
})

const files = Object.keys(result.metafile.outputs).map((file) => basename(file))
const only = (extension) => {
  const matches = files.filter((file) => file.endsWith(extension))
  if (matches.length !== 1) {
    throw new Error(`expected one ${extension} file, got ${matches.length}`)
  }
  return matches[0]
}
writeFileSync(
  `${outdir}/manifest.json`,
  JSON.stringify({ script: only('.js'), stylesheet: only('.css'), files })
)
