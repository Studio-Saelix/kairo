import { constants, type Stats } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import {
  APPIMAGE_HEADER_LENGTH,
  ORCA_PACKAGE_MARKER_MAX_BYTES,
  PACKAGE_TYPE_MARKER_MAX_BYTES,
  isAppImageHeaderBytes,
  isInside,
  isKairoPackageMarkerContent,
  resolveAppImageIdentityPaths,
  type AppImageRuntimeIdentity,
  type AppImageRuntimeIdentityInput
} from './appimage-runtime-identity'

async function readExact(handle: FileHandle, length: number): Promise<Buffer | null> {
  const bytes = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await handle.read(bytes, offset, length - offset, offset)
    if (bytesRead === 0) {
      return null
    }
    offset += bytesRead
  }
  return bytes
}

async function inspectRegularFile<T>(
  filePath: string,
  inspect: (handle: FileHandle, stats: Stats) => Promise<T> | T
): Promise<T | null> {
  let handle: FileHandle | undefined
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK)
    const stats = await handle.stat()
    return stats.isFile() ? await inspect(handle, stats) : null
  } catch {
    return null
  } finally {
    try {
      await handle?.close()
    } catch {
      // Advisory cleanup must not override the verified inspection result.
    }
  }
}

async function hasAppImageHeader(appImagePath: string): Promise<boolean> {
  return (
    (await inspectRegularFile(appImagePath, async (handle, stats) =>
      isAppImageHeaderBytes(await readExact(handle, APPIMAGE_HEADER_LENGTH), stats.mode)
    )) === true
  )
}

async function isExecutablePayloadFile(runtimeRoot: string, filePath: string): Promise<boolean> {
  try {
    const canonicalPath = await realpath(filePath)
    const stats = await stat(canonicalPath)
    return stats.isFile() && (stats.mode & 0o111) !== 0 && isInside(runtimeRoot, canonicalPath)
  } catch {
    return false
  }
}

async function readPayloadMarker(
  runtimeRoot: string,
  markerPath: string,
  maxBytes: number
): Promise<string | null> {
  try {
    const canonicalPath = await realpath(markerPath)
    if (!isInside(runtimeRoot, canonicalPath)) {
      return null
    }
    return await inspectRegularFile(canonicalPath, async (handle, stats) =>
      stats.size === 0 || stats.size > maxBytes
        ? null
        : ((await readExact(handle, stats.size))?.toString('utf8') ?? null)
    )
  } catch {
    return null
  }
}

async function hasAppImagePackageEvidence(
  runtimeRoot: string,
  resourcesPath: string
): Promise<boolean> {
  return (
    (await readPayloadMarker(
      runtimeRoot,
      join(resourcesPath, 'package-type'),
      PACKAGE_TYPE_MARKER_MAX_BYTES
    )) === 'AppImage' ||
    isKairoPackageMarkerContent(
      await readPayloadMarker(
        runtimeRoot,
        join(resourcesPath, 'app.asar.unpacked', 'out', 'package.json'),
        ORCA_PACKAGE_MARKER_MAX_BYTES
      )
    )
  )
}

/** Event-loop form of the AppImage verifier; no synchronous filesystem calls on the main thread. */
export async function resolveAppImageRuntimeIdentityAsync(
  input: AppImageRuntimeIdentityInput = {}
): Promise<AppImageRuntimeIdentity | null> {
  const paths = resolveAppImageIdentityPaths(input)
  if (!paths || !(await hasAppImageHeader(paths.appImagePath))) {
    return null
  }
  try {
    const realRuntimeRoot = await realpath(paths.runtimeRoot)
    if (
      (await realpath(paths.resourcesPath)) !== join(realRuntimeRoot, 'resources') ||
      !(await isExecutablePayloadFile(realRuntimeRoot, paths.execPath)) ||
      !(await isExecutablePayloadFile(realRuntimeRoot, paths.appRunPath)) ||
      !(await hasAppImagePackageEvidence(realRuntimeRoot, paths.resourcesPath))
    ) {
      return null
    }
  } catch {
    return null
  }
  return { appImagePath: paths.appImagePath }
}
