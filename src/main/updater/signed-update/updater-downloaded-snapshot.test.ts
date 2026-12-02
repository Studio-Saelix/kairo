import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { preExtractDownloadedAppImageUpdate } from '../../cli/appimage/appimage-copy-pre-extraction'
import { snapshotDownloadedUpdate } from './updater-downloaded-snapshot'

const cleanupPaths: string[] = []

afterEach(async () => {
  await Promise.all(
    cleanupPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

async function tempDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'kairo-update-snapshot-'))
  cleanupPaths.push(path)
  return path
}

describe('snapshotDownloadedUpdate', () => {
  it('keeps the verified bytes when the pending path is overwritten', async () => {
    const root = await tempDirectory()
    const pending = join(root, 'pending', 'Kairo-2.0.0.AppImage')
    await mkdir(dirname(pending), { recursive: true })
    await writeFile(pending, 'verified bytes')

    const snapshot = await snapshotDownloadedUpdate(pending)
    const replacement = join(root, 'replacement-download')
    await writeFile(replacement, 'replacement bytes')
    await rename(replacement, pending)

    expect(await readFile(snapshot.path, 'utf8')).toBe('verified bytes')
    await snapshot.dispose()
    await expect(readFile(snapshot.path, 'utf8')).rejects.toThrow()
  })

  it('extracts from the snapshot when a replacement arrives during extraction', async () => {
    const root = await tempDirectory()
    const pending = join(root, 'pending', 'Kairo-2.0.0.AppImage')
    const installedDir = join(root, 'installed')
    await mkdir(dirname(pending), { recursive: true })
    await mkdir(installedDir, { recursive: true })
    await writeFile(pending, 'verified bytes')
    const snapshot = await snapshotDownloadedUpdate(pending)
    const runningAppImage = join(installedDir, 'Kairo-1.0.0.AppImage')
    const installedAppImage = join(installedDir, 'Kairo-2.0.0.AppImage')
    let extractedSource = ''

    const extracted = await preExtractDownloadedAppImageUpdate(snapshot.path, async () => false, {
      appImagePath: runningAppImage,
      installedAppImagePath: installedAppImage,
      cacheRootPath: join(root, 'cache'),
      downloadVerified: true,
      probeCache: async () => null,
      log: () => {},
      runExtract: async (sourcePath, cwd) => {
        extractedSource = await readFile(sourcePath, 'utf8')
        const replacement = join(root, 'replacement-during-extraction')
        await writeFile(replacement, 'replacement during extraction')
        await rename(replacement, pending)
        const launcher = join(cwd, 'squashfs-root', 'resources', 'bin', 'kairo')
        await mkdir(dirname(launcher), { recursive: true })
        await writeFile(launcher, '', { mode: 0o755 })
      }
    })

    expect(extracted).toBe(true)
    expect(extractedSource).toBe('verified bytes')
    expect(await readFile(pending, 'utf8')).toBe('replacement during extraction')
    await snapshot.dispose()
  })
})
