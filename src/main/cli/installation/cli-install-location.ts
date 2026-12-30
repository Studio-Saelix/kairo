import { basename, join } from 'node:path'
import {
  isExecutableFile,
  samePathEntry,
  splitPathEntries,
  uniquePathEntries
} from '../command-paths/cli-install-path-format'
import {
  CLI_COMMAND_NAME,
  PRODUCT_NAME,
  WINDOWS_CLI_COMMAND_NAME
} from '#shared/app-lifecycle/identity/product-identity'
import { isSameDirectoryEntry } from './cli-command-filesystem-transaction'
import type { CliCommandInspection } from './cli-command-inspection'
import { DEV_COMMAND_NAME } from './cli-install-constants'
import type { CliInstallEnvironment } from './cli-install-environment'
import type { InstallSpec } from './cli-installer-contracts'

/** Chooses the path the command is registered at and whether it is a link or a wrapper script. */
export class CliInstallLocation {
  constructor(
    private readonly environment: CliInstallEnvironment,
    private readonly inspection: Pick<CliCommandInspection, 'inspectSymlink'>
  ) {}

  resolveInstallSpec(): InstallSpec | null {
    const commandPath = this.resolveCommandPath()
    if (!commandPath) {
      return null
    }

    if (this.environment.platform === 'darwin' || this.environment.platform === 'linux') {
      return {
        commandPath,
        installMethod: 'symlink'
      }
    }

    if (this.environment.platform === 'win32') {
      return {
        commandPath,
        installMethod: 'wrapper'
      }
    }

    return null
  }

  async resolveActiveInstallSpec(
    defaultSpec: InstallSpec,
    launcherPath: string
  ): Promise<InstallSpec> {
    if (
      this.environment.commandPathOverride ||
      this.environment.platform !== 'darwin' ||
      defaultSpec.installMethod !== 'symlink'
    ) {
      return defaultSpec
    }

    const activeCommandPath = await this.findActivePathCommand(
      launcherPath,
      defaultSpec.commandPath
    )
    return activeCommandPath
      ? {
          commandPath: activeCommandPath,
          installMethod: defaultSpec.installMethod
        }
      : defaultSpec
  }

  private async findActivePathCommand(
    launcherPath: string,
    defaultCommandPath: string
  ): Promise<string | null> {
    let reachedDefaultCommandPath = false
    for (const commandPath of this.getPathCommandCandidates(defaultCommandPath)) {
      const isDefaultCommandPath = samePathEntry(
        this.environment.platform,
        commandPath,
        defaultCommandPath
      )
      reachedDefaultCommandPath ||= isDefaultCommandPath

      if (!(await isExecutableFile(commandPath))) {
        continue
      }
      // Kairo terminals put the launcher's own dir first on PATH.
      if (await isSameDirectoryEntry(commandPath, launcherPath)) {
        continue
      }

      const status = await this.inspection.inspectSymlink(commandPath, launcherPath)
      if (status.state !== 'not_installed') {
        if (reachedDefaultCommandPath && !isDefaultCommandPath && status.state === 'conflict') {
          // Installing in the empty default slot can shadow this command without replacing it.
          continue
        }
        // Match shell PATH precedence, including conflicts that shadow Kairo.
        return commandPath
      }
    }
    return null
  }

  private getPathCommandCandidates(defaultCommandPath: string): string[] {
    const commandName = basename(defaultCommandPath)
    const pathCandidates = splitPathEntries(
      this.environment.platform,
      this.environment.processPathEnv ?? ''
    ).map((entry) => join(entry, commandName))
    return uniquePathEntries(this.environment.platform, pathCandidates)
  }

  private resolveCommandPath(): string | null {
    if (this.environment.commandPathOverride) {
      return this.environment.commandPathOverride
    }

    if (!this.environment.isPackaged) {
      if (this.environment.platform === 'darwin') {
        return `/usr/local/bin/${DEV_COMMAND_NAME}`
      }
      if (this.environment.platform === 'linux') {
        return join(this.environment.homePath, '.local', 'bin', DEV_COMMAND_NAME)
      }
      if (this.environment.platform === 'win32') {
        return join(
          this.environment.localAppDataPath,
          'Programs',
          `${PRODUCT_NAME} Dev`,
          'bin',
          `${DEV_COMMAND_NAME}.cmd`
        )
      }
    }

    if (this.environment.platform === 'darwin') {
      return this.environment.macCommandPath
    }

    if (this.environment.platform === 'linux') {
      // Linux registration stays user-scoped; it has no privileged global install flow.
      return join(this.environment.homePath, '.local', 'bin', CLI_COMMAND_NAME)
    }

    if (this.environment.platform === 'win32') {
      // Why a Kairo-owned wrapper instead of the bundled launcher: adding resources/bin to PATH
      // would publish Kairo's executable names, and Kairo must never claim them.
      return join(
        this.environment.localAppDataPath,
        'Programs',
        PRODUCT_NAME,
        'bin',
        WINDOWS_CLI_COMMAND_NAME
      )
    }

    return null
  }
}
