import type { MiotsuObjectiveRunKey } from './miotsu-objective-runs-store'
import type { OrchestrationDb } from '../orchestration-db'

export type MiotsuObjectiveReceiptRow = {
  installation_id: string
  objective_id: string
  revision: number
  receipt_id: string
  issue_id: number
  issue_kind: string
  outcome: string
  payload: string | null
  submitted_at: string
}

export function upsertMiotsuObjectiveReceipt(
  this: OrchestrationDb,
  input: MiotsuObjectiveRunKey & {
    receiptId: string
    issueId: number
    issueKind: string
    outcome: string
    payload?: string
  }
): MiotsuObjectiveReceiptRow {
  this.db
    .prepare(
      `INSERT INTO miotsu_objective_receipts (
         installation_id, objective_id, revision, receipt_id, issue_id, issue_kind,
         outcome, payload, submitted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(installation_id, objective_id, revision, receipt_id) DO UPDATE SET
         issue_id = excluded.issue_id,
         issue_kind = excluded.issue_kind,
         outcome = excluded.outcome,
         payload = excluded.payload,
         submitted_at = excluded.submitted_at`
    )
    .run(
      input.installationId,
      input.objectiveId,
      input.revision,
      input.receiptId,
      input.issueId,
      input.issueKind,
      input.outcome,
      input.payload ?? null,
      new Date().toISOString()
    )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the receipt row selected by the fixed query.
  return this.getMiotsuObjectiveReceipt(
    input.installationId,
    input.objectiveId,
    input.revision,
    input.receiptId
  ) as MiotsuObjectiveReceiptRow
}

export function getMiotsuObjectiveReceipt(
  this: OrchestrationDb,
  installationId: string,
  objectiveId: string,
  revision: number,
  receiptId: string
): MiotsuObjectiveReceiptRow | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the receipt row selected by the fixed query.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_receipts
       WHERE installation_id = ? AND objective_id = ? AND revision = ? AND receipt_id = ?`
    )
    .get(installationId, objectiveId, revision, receiptId) as MiotsuObjectiveReceiptRow | undefined
  return row ?? null
}

export function listMiotsuObjectiveReceipts(
  this: OrchestrationDb,
  key: MiotsuObjectiveRunKey
): MiotsuObjectiveReceiptRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the receipt rows selected by the fixed query.
  return this.db
    .prepare(
      `SELECT * FROM miotsu_objective_receipts
       WHERE installation_id = ? AND objective_id = ? AND revision = ?
       ORDER BY submitted_at ASC, receipt_id ASC`
    )
    .all(key.installationId, key.objectiveId, key.revision) as MiotsuObjectiveReceiptRow[]
}

export type MiotsuObjectiveReceiptStoreMethods = {
  upsertMiotsuObjectiveReceipt: typeof upsertMiotsuObjectiveReceipt
  getMiotsuObjectiveReceipt: typeof getMiotsuObjectiveReceipt
  listMiotsuObjectiveReceipts: typeof listMiotsuObjectiveReceipts
}

export function attachMiotsuObjectiveReceiptStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    upsertMiotsuObjectiveReceipt,
    getMiotsuObjectiveReceipt,
    listMiotsuObjectiveReceipts
  })
}
