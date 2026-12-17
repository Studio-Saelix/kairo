import type { BotRequestConversation, BotWakingPlace } from './bot-request-asker'
import type { AutomationTriggeredBy, BotRequestAsker } from '../../shared/bots/bot-acts-for'
import type { BotRequestPurpose } from './bot-request-policy'
import type { BotGroupPeerScope } from '../../shared/bots/bot-group-schema'

/** What Kairo keeps beside the mail: never written from the sender's own fields. */
export type BotRequestRecord = {
  group?: BotGroupPeerScope
  /** The uid of the item `send --item` named: an ask about it stops waiting once it is closed or gone. */
  item?: string
  fromBotId: string | null
  fromBotName: string | null
  /** Sent by an agent on a computer paired with this one, either side of the pairing ('' when
   *  unnamed; see PairedSender); `fromBotName` is then that computer's bot. */
  fromPairedComputer?: string
  /** Read only, from records saved before `fromPairedComputer`: a paired server's agent. */
  fromPairedServer?: string
  /** Read only, from records saved before `fromPairedComputer`: a paired computer (null unnamed). */
  fromComputer?: string | null
  /** Sent by a worker that bot started, for it; the answer goes to the worker. */
  fromWorker?: boolean
  /** The asking chat has no card for it (a paired computer's `send --on` leaves none), so its
   *  sender passes the answer on. */
  cardless?: true
  toBotId: string
  toBotName: string
  purpose: BotRequestPurpose
  depth: number
  askers: BotRequestAsker[]
  /** Who asked the sending turn, for its labels and answer route; absent on records before it. */
  askedBy?: BotRequestAsker[]
  /** The original message's text, when a person's. */
  request: string | null
  conversation: BotRequestConversation | null
  /** What started the sending automation's conversation, for the record. */
  triggeredBy?: AutomationTriggeredBy
  /** The event that started this chain, from the host's own record of the run; every request the
   *  chain sends carries it on. */
  origin?: AutomationTriggeredBy
  /** The thread, issue or pull request the chain started in, from the host's record of the turn that
   *  woke there; every request the chain sends carries it on. */
  originPlace?: BotWakingPlace
  /** The sending chat, when the turn that sent it was its conversation's: answers to it go there. */
  askedInConversation?: string
  /** The request from another chat the sending turn was answering: what comes back goes on there. */
  answersRequest?: string
}
