import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export type DownloadedUpdateSnapshot = {
  /** Private hard link whose bytes survive a later rename over the pending path. */
  path: string
  dispose: () => Promise<void>
}

/**
 * Pin the downloaded bytes before verification. The updater replaces a download by renaming over
 * its pending path, which leaves this link on the verified inode and keeps the install cache key.
 */
export async function snapshotDownloadedUpdate(
  downloadedFile: string
): Promise<DownloadedUpdateSnapshot> {
  const stats = await lstat(downloadedFile)
  if (!stats.isFile()) {
    throw new Error('downloaded update is not a regular file')
  }
  // The updater empties its `pending` directory on the next download, so keep the link beside it.
  const directory = join(dirname(dirname(downloadedFile)), `.kairo-verified-${randomUUID()}`)
  await mkdir(directory, { recursive: false, mode: 0o700 })
  const path = join(directory, basename(downloadedFile))
  try {
    await link(downloadedFile, path)
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return {
    path,
    dispose: async () => {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    }
  }
}
