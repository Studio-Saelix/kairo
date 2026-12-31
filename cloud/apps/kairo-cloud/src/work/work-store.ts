import {
  WorkHostToolsSchema,
  type WorkHostTools,
  type WorkQuestion,
  type WorkRecord,
  type WorkReport
} from '@orca-cloud/connector-contract'
import { openSecretText, sealSecret, SecretBoxError } from '../auth/secret-box.js'
import type { Database, Queryable } from '../db/pool.js'

export const CONSOLE_CHANNEL = 'kairo_console'
// Closed work leaves the cloud after this, whether or not its host ever comes back.
export const WORK_RETENTION_DAYS = 7
// 2.5 heartbeats: a host that missed two is away and its facts read as last known.
export const WORK_FRESH_SECONDS = 150
export const WORK_ROW_LIMIT = 2_000

export type ReportOutcome = 'taken' | 'out_of_step' | 'machine_revoked'

type HostKey = Readonly<{ accountId: string; machineId: string }>

export async function applyWorkReport(
  db: Database,
  key: Buffer,
  { accountId, machineId }: HostKey,
  report: WorkReport
): Promise<ReportOutcome> {
  return db.withTransaction(async (tx) => {
    // Locked against a revoke, which would otherwise leave rows behind for a host that is gone.
    const machine = await tx.query(
      `SELECT 1 FROM machines
        WHERE account_id = $1 AND machine_id = $2 AND revoked_at IS NULL FOR SHARE`,
      [accountId, machineId]
    )
    if (!machine.rows[0]) {
      return 'machine_revoked'
    }
    const groups = report.host?.groups ?? null
    const tools = report.host?.tools === undefined ? null : JSON.stringify(report.host.tools)
    const held = await tx.query(
      `SELECT epoch, seq, takes_actions, tools IS DISTINCT FROM $4::jsonb AS has_other_tools,
              action_groups IS DISTINCT FROM $5::text[] AS has_other_groups,
              reported_at > now() - $3::int * interval '1 second' AS fresh
         FROM host_work_reports WHERE account_id = $1 AND machine_id = $2 FOR UPDATE`,
      [accountId, machineId, WORK_FRESH_SECONDS, tools, groups]
    )
    const last = held.rows[0]
    const isWhole = report.seq === 0
    if (!isWhole && (last?.epoch !== report.epoch || Number(last?.seq) !== report.seq - 1)) {
      return 'out_of_step'
    }
    await tx.query(
      `INSERT INTO host_work_reports
         (account_id, machine_id, epoch, seq, left_out, host_name, runs_work, takes_actions, tools,
          action_groups)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (account_id, machine_id) DO UPDATE
         SET epoch = EXCLUDED.epoch, seq = EXCLUDED.seq, left_out = EXCLUDED.left_out,
             host_name = EXCLUDED.host_name, runs_work = EXCLUDED.runs_work,
             takes_actions = EXCLUDED.takes_actions, tools = EXCLUDED.tools,
             action_groups = EXCLUDED.action_groups, reported_at = now()`,
      [
        accountId,
        machineId,
        report.epoch,
        report.seq,
        report.leftOut,
        report.host?.name ?? null,
        report.host?.runsWork ?? null,
        report.host?.takesActions ?? null,
        tools,
        groups
      ]
    )
    await tx.query(
      isWhole
        ? `DELETE FROM host_work
            WHERE account_id = $1 AND machine_id = $2 AND record_id <> ALL ($3::text[])`
        : `DELETE FROM host_work
            WHERE account_id = $1 AND machine_id = $2 AND record_id = ANY ($3::text[])`,
      [accountId, machineId, isWhole ? report.records.map(({ id }) => id) : report.removed]
    )
    if (report.records.length > 0) {
      await tx.query(
        `INSERT INTO host_work
           (account_id, machine_id, record_id, team_id, cause, kind, record, question, closed_at)
         SELECT $1, $2, r.id, (SELECT team_id FROM team_members WHERE account_id = $1), r.cause, r.kind, r.record, decode(r.question, 'base64'),
                -- LEAST skips nulls, so without the CASE open work would count as closed now.
                CASE WHEN r.closed_ms IS NOT NULL
                     THEN LEAST(to_timestamp(r.closed_ms / 1000.0), now()) END
           FROM jsonb_to_recordset($3::jsonb)
             AS r (id text, cause jsonb, kind text, record jsonb, question text, closed_ms float8)
         ON CONFLICT (account_id, machine_id, record_id) DO UPDATE
           SET cause = EXCLUDED.cause, kind = EXCLUDED.kind, record = EXCLUDED.record,
               question = EXCLUDED.question, closed_at = EXCLUDED.closed_at, reported_at = now()`,
        [accountId, machineId, JSON.stringify(report.records.map((record) => rowOf(key, record)))]
      )
    }
    const switched = (last?.takes_actions ?? null) !== (report.host?.takesActions ?? null)
    if (
      isWhole ||
      switched ||
      last?.has_other_tools === true ||
      last?.has_other_groups === true ||
      last?.fresh !== true ||
      report.records.length + report.removed.length > 0
    ) {
      await tellConsole(tx, accountId)
    }
    return 'taken'
  })
}

function rowOf(key: Buffer, given: WorkRecord): Record<string, unknown> {
  const { id, kind, cause, ...rest } = given
  const { question, ...record } = 'question' in rest ? rest : { ...rest, question: undefined }
  return {
    id,
    kind,
    cause,
    record,
    question: question ? sealSecret(key, JSON.stringify(question)).toString('base64') : null,
    closed_ms: 'closedAt' in record ? (record.closedAt ?? null) : null
  }
}

/** Delivered when the transaction commits, and never if it rolls back. */
export async function tellConsole(tx: Queryable, accountId: string): Promise<void> {
  await tx.query('SELECT pg_notify($1, $2)', [CONSOLE_CHANNEL, accountId])
}

export async function forgetHostWork(
  tx: Queryable,
  { accountId, machineId }: HostKey
): Promise<void> {
  await tx.query('DELETE FROM host_work_reports WHERE account_id = $1 AND machine_id = $2', [
    accountId,
    machineId
  ])
  await tellConsole(tx, accountId)
}

export type ReportingHost = Readonly<{
  machineId: string
  reportedAt: Date
  isFresh: boolean
  leftOut: number
  // Whether its owner lets the console act on its bots. Null from a Kairo too old to take actions.
  takesActions: boolean | null
  // Every group of actions its owner turned on. Null from a Kairo too old to have any other.
  groups: string[] | null
  // The project tools it is signed in to. Null from a Kairo too old to say.
  tools: WorkHostTools | null
}>

type Shown<T> = T extends WorkRecord
  ? Omit<T, 'question'> & { machineId: string; reportedAt: Date; question: WorkQuestion | null }
  : never
export type WorkRow = Readonly<Shown<WorkRecord>>

export async function listReportingHosts(
  db: Queryable,
  accountId: string
): Promise<ReportingHost[]> {
  const result = await db.query(
    `SELECT machine_id, reported_at, left_out, takes_actions, tools, action_groups,
            reported_at > now() - $2::int * interval '1 second' AS fresh
       FROM host_work_reports WHERE account_id = $1 ORDER BY machine_id`,
    [accountId, WORK_FRESH_SECONDS]
  )
  return result.rows.map((row) => ({
    machineId: String(row.machine_id),
    reportedAt: row.reported_at as Date,
    isFresh: row.fresh === true,
    leftOut: Number(row.left_out),
    takesActions: row.takes_actions === null ? null : row.takes_actions === true,
    groups: row.action_groups as string[] | null,
    tools: WorkHostToolsSchema.nullable().parse(row.tools)
  }))
}

export async function listWork(db: Queryable, key: Buffer, accountId: string): Promise<WorkRow[]> {
  const result = await db.query(
    `SELECT machine_id, record_id, cause, kind, record, question, reported_at
       FROM host_work
      WHERE account_id = $1
        AND (closed_at IS NULL OR closed_at > now() - $2::int * interval '1 day')
      ORDER BY closed_at DESC NULLS FIRST, reported_at DESC, record_id
      LIMIT $3`,
    [accountId, WORK_RETENTION_DAYS, WORK_ROW_LIMIT]
  )
  return result.rows.map(
    (row) =>
      ({
        ...(row.record as object),
        id: String(row.record_id),
        kind: row.kind,
        cause: row.cause,
        machineId: String(row.machine_id),
        reportedAt: row.reported_at,
        question: row.question === null ? null : openQuestion(key, row.question as Buffer)
      }) as WorkRow
  )
}

// A question sealed with a key that was replaced since can't be read; its work still shows.
function openQuestion(key: Buffer, sealed: Buffer): WorkQuestion | null {
  try {
    return JSON.parse(openSecretText(key, sealed)) as WorkQuestion
  } catch (caught) {
    if (caught instanceof SecretBoxError) {
      return null
    }
    throw caught
  }
}

/** The question an answer names, or null once its bot asks nothing or something else. */
export async function findOpenQuestion(
  db: Queryable,
  key: Buffer,
  { accountId, machineId }: HostKey,
  { itemId, questionId }: Readonly<{ itemId: string; questionId: string }>
): Promise<WorkQuestion | null> {
  const result = await db.query(
    `SELECT question FROM host_work
      WHERE account_id = $1 AND machine_id = $2 AND record_id = $3 AND question IS NOT NULL`,
    [accountId, machineId, `item:${itemId}`]
  )
  const row = result.rows[0]
  const question = row ? openQuestion(key, row.question as Buffer) : null
  return question?.id === questionId ? question : null
}
