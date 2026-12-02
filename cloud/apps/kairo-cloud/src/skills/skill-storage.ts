import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { SKILL_LIMITS } from './skill-limits.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHA256 = /^[a-f0-9]{64}$/
const STORAGE_KEY = /^blobs\/([a-f0-9]{2})\/([a-f0-9]{64})\.tar\.gz$/

export type SkillBlobStore = {
  /** Creates the quarantine directory (the volume root of the app is read-only). */
  prepare(): Promise<void>
  /** A crash-safe temp path inside quarantine/ for the in-flight multipart body. */
  quarantineTempPath(uploadId: string): string
  /** Durably renames the temp file to the upload's quarantine entry. */
  commitQuarantine(uploadId: string, tempPath: string): Promise<void>
  openQuarantine(uploadId: string): Promise<Readable | null>
  removeQuarantine(uploadId: string): Promise<void>
  /** Atomic, content-addressed promotion; identical bytes already present are reused. */
  promote(uploadId: string, archiveSha256: string): Promise<string>
  openBlob(storageKey: string): Promise<{ stream: Readable; size: number } | null>
  sweepBlobs(input: {
    keep: ReadonlySet<string>
    deletedAtByKey: ReadonlyMap<string, number | null>
    cutoffMs: number
    orphanCutoffMs: number
    /**
     * Runs the unlink inside the caller's lock and reference re-check; it returns whether the file
     * was removed. Without it the sweep unlinks directly (tests and standalone callers only).
     */
    gate?: (key: string, remove: () => Promise<void>) => Promise<boolean>
  }): Promise<number>
  sweepQuarantine(activeUploadIds: ReadonlySet<string>, cutoffMs: number): Promise<number>
}

export type SkillBlobStoreHooks = Readonly<{
  /** Test seam: runs after the rename and before the version row commits. */
  afterPromote?: (storageKey: string) => Promise<void>
}>

export function skillStorageKey(archiveSha256: string): string {
  if (!SHA256.test(archiveSha256)) throw new Error('skill archive digest is not a sha256')
  return `blobs/${archiveSha256.slice(0, 2)}/${archiveSha256}.tar.gz`
}

function assertUploadId(uploadId: string): void {
  if (!UUID.test(uploadId)) throw new Error('skill upload id is not a uuid')
}

function storagePath(root: string, storageKey: string): string {
  const match = STORAGE_KEY.exec(storageKey)
  if (match === null || match[1] === undefined || match[2] === undefined) {
    throw new Error('skill storage key is not content-addressed')
  }
  return join(root, 'blobs', match[1], `${match[2]}.tar.gz`)
}

function quarantinePath(root: string, uploadId: string): string {
  assertUploadId(uploadId)
  return join(root, 'quarantine', uploadId)
}

async function syncDirectory(path: string): Promise<void> {
  try {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    // Some platforms refuse to open a directory; rename is still atomic there.
  }
}

async function isOlderThan(path: string, cutoffMs: number): Promise<boolean> {
  try {
    return (await stat(path)).mtimeMs < cutoffMs
  } catch {
    return false
  }
}

export function createSkillBlobStore(
  root: string,
  hooks: SkillBlobStoreHooks = {}
): SkillBlobStore {
  return {
    async prepare() {
      await mkdir(join(root, 'quarantine'), { recursive: true })
      await mkdir(join(root, 'blobs'), { recursive: true })
    },

    quarantineTempPath(uploadId) {
      quarantinePath(root, uploadId)
      return join(root, 'quarantine', `${uploadId}.${randomBytes(6).toString('hex')}.tmp`)
    },

    async commitQuarantine(uploadId, tempPath) {
      const target = quarantinePath(root, uploadId)
      await rename(tempPath, target)
      await syncDirectory(join(root, 'quarantine'))
    },

    async openQuarantine(uploadId) {
      const path = quarantinePath(root, uploadId)
      try {
        const info = await stat(path)
        if (!info.isFile()) return null
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') return null
        throw error
      }
      return createReadStream(path)
    },

    async removeQuarantine(uploadId) {
      await rm(quarantinePath(root, uploadId), { force: true })
    },

    async promote(uploadId, archiveSha256) {
      const key = skillStorageKey(archiveSha256)
      const target = storagePath(root, key)
      await mkdir(join(root, 'blobs', archiveSha256.slice(0, 2)), { recursive: true })
      const source = quarantinePath(root, uploadId)
      try {
        // Identical bytes are already stored under their digest; nothing to replace.
        await stat(target)
        await rm(source, { force: true })
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'ENOENT') throw error
        await rename(source, target)
        await syncDirectory(join(root, 'blobs', archiveSha256.slice(0, 2)))
      }
      if (hooks.afterPromote !== undefined) await hooks.afterPromote(key)
      return key
    },

    async openBlob(storageKey) {
      const path = storagePath(root, storageKey)
      let size: number
      try {
        const info = await stat(path)
        if (!info.isFile()) return null
        size = info.size
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') return null
        throw error
      }
      if (size < 1 || size > SKILL_LIMITS.maxCompressedBytes) return null
      return { stream: createReadStream(path), size }
    },

    async sweepBlobs({ keep, deletedAtByKey, cutoffMs, orphanCutoffMs, gate }) {
      const removeBlob = async (path: string): Promise<void> => {
        await rm(path, { force: true })
      }
      const blobsRoot = join(root, 'blobs')
      let removed = 0
      let buckets: string[]
      try {
        buckets = (await readdir(blobsRoot, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory() && /^[a-f0-9]{2}$/.test(entry.name))
          .map((entry) => entry.name)
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') return 0
        throw error
      }
      for (const bucket of buckets) {
        const directory = join(blobsRoot, bucket)
        let files: string[]
        try {
          files = (await readdir(directory, { withFileTypes: true }))
            .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.tar\.gz$/.test(entry.name))
            .map((entry) => entry.name)
        } catch {
          continue
        }
        for (const name of files) {
          const key = `blobs/${bucket}/${name}`
          if (keep.has(key)) continue
          const path = join(directory, name)
          const deletedAt = deletedAtByKey.get(key)
          const eligible =
            deletedAt !== undefined && deletedAt !== null
              ? // A grant minted before the delete stays valid for its full 5 minutes.
                deletedAt <= cutoffMs
              : await isOlderThan(path, orphanCutoffMs)
          if (!eligible) continue
          if (gate === undefined) {
            await removeBlob(path)
            removed += 1
            continue
          }
          const removedHere = await gate(key, () => removeBlob(path))
          if (removedHere) removed += 1
        }
      }
      return removed
    },

    async sweepQuarantine(activeUploadIds, cutoffMs) {
      const directory = join(root, 'quarantine')
      let files: string[]
      try {
        files = (await readdir(directory))
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') return 0
        throw error
      }
      let removed = 0
      for (const name of files) {
        const path = join(directory, name)
        if (!(await isOlderThan(path, cutoffMs))) continue
        const uploadId = name.slice(0, 36)
        if (activeUploadIds.has(uploadId)) continue
        await rm(path, { force: true })
        removed += 1
      }
      return removed
    }
  }
}
