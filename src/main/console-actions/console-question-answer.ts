import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import { parseBotItemEventId } from '../../shared/bots/items/bot-items'
import { BotItemError } from '../bots/items/bot-item-error'
import { formatBotItemAnswerText } from '../bots/items/bot-item-answer-format'
import { refusedBecause, refusedSaying, type ConsoleOutcome } from '../lib/console-action-outcome'
import { botItemQuestionShape } from '../../shared/bots/items/bot-item-ask'
import type { BotItemsRemote } from '../bots/items/bot-items-ops'
import type { BotItemRecord } from '../bots/items/bot-items-schema'

export type QuestionAnswer = Extract<ConsoleAction, { do: 'question.answer' }>

export type ConsoleAnswerDeps = {
  items: Pick<BotItemsRemote, 'get' | 'events' | 'ownerComment'>
  hasBot: (botId: string) => boolean
  changed: (item: BotItemRecord) => void
}

/** The owner's answer, written on the item as Kairo's own Items view writes it. */
export async function answerQuestion(
  { items, hasBot, changed }: ConsoleAnswerDeps,
  action: QuestionAnswer,
  deliveryId: string
): Promise<ConsoleOutcome> {
  const item = await items.get(action.itemId)
  if (!item || !hasBot(item.ownerBotId)) {
    return refusedBecause('not_found')
  }
  const questionId = parseBotItemEventId(action.questionId)
  if (item.status !== 'needs_you' || questionId === null || item.questionEvent !== questionId) {
    return refusedBecause('question_closed')
  }
  const [question] = await items.events(item.uid, questionId - 1, 1)
  if (question?.id !== questionId) {
    return refusedBecause('question_closed')
  }
  const text = answerText(question.data, action.answers)
  if (text === null) {
    return refusedSaying('invalid', 'That doesn’t answer what the bot asked.')
  }
  try {
    await items.ownerComment(
      item.uid,
      text,
      { kind: 'owner' },
      [],
      undefined,
      deliveryId,
      questionId
    )
  } catch (error) {
    if (error instanceof BotItemError) {
      return error.code === 'item_changed' || error.code === 'item_closed'
        ? refusedBecause('question_closed')
        : refusedSaying('invalid', error.message)
    }
    throw error
  }
  changed(item)
  return { ok: true }
}

function answerText(
  question: Record<string, unknown>,
  answers: QuestionAnswer['answers']
): string | null {
  if (botItemQuestionShape(question).decisions.length === 0) {
    const [only] = answers
    return answers.length === 1 && only?.text && only.options.length === 0
      ? formatBotItemAnswerText(question, { mode: 'prose', text: only.text })
      : null
  }
  return formatBotItemAnswerText(question, {
    mode: 'structured',
    answers: answers.map(({ options, text }) => ({
      optionIndices: options,
      ...(text ? { text } : {})
    }))
  })
}
