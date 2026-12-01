// Signed auto-update is a release-only capability. Contributor and development builds compile the
// literal false so they behave exactly as before the Kairo feed existed.
function kairoUpdateBuildDefines(env = process.env) {
  return {
    KAIRO_UPDATES_ENABLED: JSON.stringify(env.KAIRO_UPDATES_ENABLED === '1')
  }
}

module.exports = { kairoUpdateBuildDefines }
