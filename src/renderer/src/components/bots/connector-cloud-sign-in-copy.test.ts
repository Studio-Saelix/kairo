import { expect, it } from 'vitest'
import { botGitHubErrorMessage } from './github/bot-github-copy'
import { botLinearErrorMessage } from './linear/bot-linear-copy'
import { botSlackErrorMessage } from './slack/bot-slack-copy'

it('names Kairo Cloud, never Kairo Cloud, when a connector needs sign-in', () => {
  const messages = [
    botGitHubErrorMessage('signed_out', null),
    botGitHubErrorMessage('cloud_unreachable', null),
    botSlackErrorMessage('signed_out', null),
    botSlackErrorMessage('cloud_unreachable', null),
    botLinearErrorMessage('signed_out', null),
    botLinearErrorMessage('cloud_unreachable', null)
  ]
  for (const message of messages) {
    expect(message).toContain('Kairo Cloud')
    expect(message).not.toContain('Kairo')
  }
})
