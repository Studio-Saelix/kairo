import { createInterface } from 'node:readline/promises'
import { z } from 'zod'
import { decodeEncryptionKey, sealSecret } from '../auth/secret-box.js'
import { hashPassword } from '../auth/password.js'
import { generateTotpSecret, base32Decode, totpUri } from '../auth/totp.js'
import { ConfigError, parseDatabaseUrl } from '../config.js'
import { createDatabase, type Database } from '../db/pool.js'
import {
  createAccount,
  disableAccount,
  findAccountByEmail,
  listAccounts,
  revokeFamiliesForAccount,
  revokeMachinesForAccount,
  updatePasswordHash
} from '../identity/identity-store.js'
import { createTeamFor } from '../teams/team-store.js'

const FLAGS = new Set(['--email', '--team', '--password-stdin', '--totp-stdin'])
const BOOLEAN_FLAGS = new Set(['--password-stdin', '--totp-stdin'])

type Command = 'create' | 'reset-password' | 'disable' | 'list'
const COMMANDS = new Set<Command>(['create', 'reset-password', 'disable', 'list'])

type Parsed = {
  command: Command
  values: Map<string, string>
  switches: Set<string>
}

class UsageError extends Error {
  override name = 'UsageError'
}

function parseArgs(argv: readonly string[]): Parsed {
  const command = argv[0]
  if (!command || !COMMANDS.has(command as Command)) {
    throw new UsageError(
      'usage: account <create|reset-password|disable|list> [--email <email>] [--team <name>] [--password-stdin] [--totp-stdin]'
    )
  }
  const values = new Map<string, string>()
  const switches = new Set<string>()
  for (let index = 1; index < argv.length; index += 1) {
    const raw = argv[index] as string
    const [flag, inline] = raw.includes('=')
      ? [raw.slice(0, raw.indexOf('=')), raw.slice(raw.indexOf('=') + 1)]
      : [raw, undefined]
    if (!FLAGS.has(flag)) {
      throw new UsageError(`unknown argument: ${raw}`)
    }
    if (BOOLEAN_FLAGS.has(flag)) {
      if (inline !== undefined) {
        throw new UsageError(`${flag} does not take a value`)
      }
      if (switches.has(flag)) {
        throw new UsageError(`duplicate argument: ${flag}`)
      }
      switches.add(flag)
      continue
    }
    const value = inline ?? argv[index + 1]
    if (value === undefined || (inline === undefined && value.startsWith('--'))) {
      throw new UsageError(`${flag} needs a value`)
    }
    if (inline === undefined) {
      index += 1
    }
    if (values.has(flag)) {
      throw new UsageError(`duplicate argument: ${flag}`)
    }
    values.set(flag, value)
  }
  return { command: command as Command, values, switches }
}

function emailOf(parsed: Parsed): string {
  const email = parsed.values.get('--email')?.trim().toLowerCase()
  if (!email || !z.email().safeParse(email).success) {
    throw new UsageError('--email must be a valid address')
  }
  return email
}

// Each new account starts a team of its own (ADR-0013).
function teamNameOf(parsed: Parsed): string | null {
  const name = parsed.values.get('--team')?.trim() ?? null
  if (name !== null && (name.length === 0 || name.length > 128)) {
    throw new UsageError('--team must be 1-128 characters')
  }
  return name
}

async function readStdinLines(): Promise<string[]> {
  const lines: string[] = []
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      lines.push(line)
    }
  } finally {
    reader.close()
  }
  return lines
}

// Passwords keep their spacing; only the line terminator is removed by the line reader.
async function readPasswordAndTotp(
  parsed: Parsed
): Promise<{ password: string; totpSecret?: string }> {
  if (!parsed.switches.has('--password-stdin')) {
    throw new UsageError('--password-stdin is required; passwords are never read from argv')
  }
  const lines = await readStdinLines()
  const password = lines[0] ?? ''
  if (password.length < 12 || password.length > 1024) {
    throw new UsageError('password must be 12-1024 characters on the first stdin line')
  }
  if (!parsed.switches.has('--totp-stdin')) {
    return { password }
  }
  const secret = (lines[1] ?? '').trim().toUpperCase()
  const decoded = base32Decode(secret)
  if (!decoded || decoded.length < 10) {
    throw new UsageError('the TOTP secret on the second stdin line must be base32')
  }
  return { password, totpSecret: secret }
}

function encryptionKey(): Buffer {
  const value = process.env.TOKEN_ENCRYPTION_KEY
  if (!value) {
    throw new UsageError('TOKEN_ENCRYPTION_KEY must be set')
  }
  return decodeEncryptionKey(value)
}

function databaseUrl(): string {
  try {
    return parseDatabaseUrl(process.env)
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new UsageError(error.problems.join('; '))
    }
    throw error
  }
}

async function requireAccount(db: Database, email: string) {
  const account = await findAccountByEmail(db, email)
  if (!account) {
    throw new UsageError(`no account for ${email}`)
  }
  return account
}

async function run(db: Database, parsed: Parsed): Promise<Record<string, unknown>> {
  switch (parsed.command) {
    case 'create': {
      const email = emailOf(parsed)
      const { password, totpSecret } = await readPasswordAndTotp(parsed)
      if (await findAccountByEmail(db, email)) {
        throw new UsageError(`account ${email} already exists`)
      }
      const secret = totpSecret ?? generateTotpSecret()
      const name = teamNameOf(parsed)
      const passwordHash = await hashPassword(password)
      const totpSealed = sealSecret(encryptionKey(), secret)
      const { account, team } = await db.withTransaction(async (tx) => {
        const created = await createAccount(tx, { email, passwordHash, totpSealed })
        const fallbackName = (email.split('@')[0] ?? email).slice(0, 128)
        const team = await createTeamFor(tx, { accountId: created.id, name, fallbackName })
        return { account: created, team }
      })
      return {
        created: account,
        team: team.name,
        ...(totpSecret ? {} : { totpSecret: secret, totpUri: totpUri(secret, account.email) })
      }
    }
    case 'reset-password': {
      const email = emailOf(parsed)
      const account = await requireAccount(db, email)
      const { password } = await readPasswordAndTotp(parsed)
      const passwordHash = await hashPassword(password)
      await db.withTransaction(async (tx) => {
        await updatePasswordHash(tx, account.id, passwordHash)
        // A password change must end every existing sign-in.
        await revokeFamiliesForAccount(tx, account.id, 'password_reset')
      })
      return { reset: { id: account.id, email: account.email } }
    }
    case 'disable': {
      const email = emailOf(parsed)
      const account = await requireAccount(db, email)
      await db.withTransaction(async (tx) => {
        await disableAccount(tx, account.id)
        await revokeFamiliesForAccount(tx, account.id, 'account_disabled')
        await revokeMachinesForAccount(tx, account.id)
      })
      return { disabled: { id: account.id, email: account.email } }
    }
    case 'list': {
      return {
        accounts: (await listAccounts(db)).map((account) => ({
          id: account.id,
          email: account.email,
          displayName: account.displayName,
          team: account.team,
          disabled: account.disabledAt !== null,
          createdAt: account.createdAt.toISOString(),
          lastLoginAt: account.lastLoginAt?.toISOString() ?? null
        }))
      }
    }
  }
}

async function main(argv: readonly string[]): Promise<number> {
  let parsed: Parsed
  let db: Database
  try {
    parsed = parseArgs(argv)
    db = createDatabase(databaseUrl(), {
      debug: () => {},
      info: () => {},
      warn: (message) => process.stderr.write(`${message}\n`),
      error: (message) => process.stderr.write(`${message}\n`)
    })
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 2
  }
  try {
    const result = await run(db, parsed)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof UsageError ? 2 : 1
  } finally {
    await db.close()
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2))
}
