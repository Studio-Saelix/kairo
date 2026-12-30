import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checksumOf,
  loadMigrations,
  MigrationError,
  planMigrations,
  type Migration
} from './migrate.js'

const dirs: string[] = []
function migrationsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'kairo-cloud-migrations-'))
  dirs.push(dir)
  for (const [name, sql] of Object.entries(files)) {
    writeFileSync(join(dir, name), sql)
  }
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const migration = (version: number, sql: string): Migration => ({
  version,
  name: `m${version}`,
  checksum: checksumOf(sql),
  sql
})

describe('loadMigrations', () => {
  it('orders files by numeric version, not directory order', () => {
    const dir = migrationsDir({
      '0010_ten.sql': 'select 10',
      '0002_two.sql': 'select 2',
      '0001_one.sql': 'select 1'
    })
    expect(loadMigrations(dir).map((m) => [m.version, m.name])).toEqual([
      [1, 'one'],
      [2, 'two'],
      [10, 'ten']
    ])
  })

  it('refuses a misnamed file and a duplicate version', () => {
    expect(() => loadMigrations(migrationsDir({ '1_init.sql': '' }))).toThrow(MigrationError)
    expect(() => loadMigrations(migrationsDir({ '0001_a.sql': '', '0001_b.sql': '' }))).toThrow(
      /duplicate migration version 1/
    )
  })

  it('ships 0001_init as the first migration', () => {
    expect(loadMigrations()[0]).toMatchObject({ version: 1, name: 'init' })
  })
})

describe('planMigrations', () => {
  const files = [migration(1, 'create table a ()'), migration(2, 'create table b ()')]

  it('plans only what the database has not applied', () => {
    expect(planMigrations(files, []).pending.map((m) => m.version)).toEqual([1, 2])
    const applied = files
      .slice(0, 1)
      .map(({ version, name, checksum }) => ({ version, name, checksum }))
    expect(planMigrations(files, applied).pending.map((m) => m.version)).toEqual([2])
  })

  it('is a no-op once everything is applied', () => {
    const applied = files.map(({ version, name, checksum }) => ({ version, name, checksum }))
    expect(planMigrations(files, applied).pending).toEqual([])
  })

  it('refuses a file whose checksum changed after it was applied', () => {
    const applied = [{ version: 1, name: 'm1', checksum: checksumOf('create table a (id int)') }]
    expect(() => planMigrations(files, applied)).toThrow(/was changed after it was applied/)
  })

  it('refuses a database that is ahead of the build', () => {
    const applied = [{ version: 3, name: 'm3', checksum: checksumOf('x') }]
    expect(() => planMigrations(files, applied)).toThrow(/does not ship/)
  })
})
