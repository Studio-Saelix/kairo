/** What this computer's owner allows from Kairo Cloud's console. Each is absent, or off, until they turn it on. */
export type ConsoleActionSettings = {
  /** Act on this computer's bots and automations. */
  consoleBotActionsEnabled?: boolean
  /** Act on pull requests, and on issues in every project tool. */
  consolePullActionsEnabled?: boolean
}
