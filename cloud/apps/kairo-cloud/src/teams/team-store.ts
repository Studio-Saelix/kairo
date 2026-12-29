import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'

export type Team = Readonly<{
  id: string
  name: string
  // What Kairo on a machine knows the team by.
  orgId: string
}>

type ConfiguredOrg = Pick<Config['auth'], 'organizationId' | 'organizationName'>

/** The account's team is the edge of everything it can reach, so an account without one gets nothing. */
export async function teamOf(db: Queryable, accountId: string, org: ConfiguredOrg): Promise<Team> {
  const result = await db.query(
    `SELECT t.id, t.name, t.uses_configured_org
       FROM team_members m JOIN teams t ON t.id = m.team_id
      WHERE m.account_id = $1`,
    [accountId]
  )
  const row = result.rows[0]
  if (!row) {
    throw new Error('account has no team')
  }
  const id = String(row.id)
  return {
    id,
    name: row.name === null ? org.organizationName : String(row.name),
    orgId: row.uses_configured_org === true ? org.organizationId : id
  }
}

/** Gives a new account a team of its own. The first one on a server goes by the configured organization. */
export async function createTeamFor(
  tx: Queryable,
  {
    accountId,
    name,
    fallbackName
  }: { accountId: string; name: string | null; fallbackName: string }
): Promise<{ id: string; name: string | null }> {
  const team = await tx.query(
    `INSERT INTO teams (name, uses_configured_org)
     SELECT COALESCE($1, CASE WHEN first THEN NULL ELSE $2 END), first
       FROM (SELECT NOT EXISTS (SELECT 1 FROM teams WHERE uses_configured_org) AS first) AS place
     RETURNING id, name`,
    [name, fallbackName]
  )
  const row = team.rows[0]
  const id = String(row?.id)
  await tx.query('INSERT INTO team_members (team_id, account_id) VALUES ($1, $2)', [id, accountId])
  return { id, name: row?.name == null ? null : String(row.name) }
}
