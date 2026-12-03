/**
 * Kairo has no authorized upstream app-owned feedback or promotional service. The changelog and
 * agent model list are static files in this repository, so they need no server. The rollout feed
 * changes app behaviour and stays fail-closed until the automatic signing run has published a
 * verified signature to the content-feed branch, when the owner flips the flag.
 */
export const APPLICATION_FEEDBACK_CONFIGURED = false
export const APPLICATION_PROMOTIONAL_CONTENT_CONFIGURED = false
export const APPLICATION_CHANGELOG_CONFIGURED = true
export const AGENT_CLI_REMOTE_REQUIREMENTS_CONFIGURED = true
export const PLUGIN_INSTALL_STATS_CONFIGURED = false
export const PLUGIN_INSTALL_REPORTING_CONFIGURED = false
