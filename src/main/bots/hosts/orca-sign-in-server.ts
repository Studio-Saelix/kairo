import { hostname } from 'node:os'
import type { OrcaSignInServer } from '#shared/bots/hosts/host-orca-sign-in'

/** This host's name for its signed-out copy when it is a headless Kairo server (`kairo serve`, orcad),
 *  as `kairo auth login` names it; null on a computer with Kairo's window. */
export function orcaSignInServer(runtime: { servesWithoutWindow(): boolean }): OrcaSignInServer {
  return runtime.servesWithoutWindow() ? hostname().slice(0, 256) : null
}
