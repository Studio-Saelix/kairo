const {
  origin: KAIRO_CLOUD_DEFAULT_ORIGIN
} = require('../../../src/shared/kairo-cloud-default-origin.json')

// The connector has no independent default: a build that names only the API host polls that host.
function kairoCloudBuildValues(env = process.env) {
  const apiUrl = env.KAIRO_CLOUD_API_URL || KAIRO_CLOUD_DEFAULT_ORIGIN
  return {
    configured: env.KAIRO_CLOUD_CONFIGURED === '1',
    apiUrl,
    connectorUrl: env.KAIRO_CLOUD_CONNECTOR_URL || apiUrl
  }
}

/** Defines for Vite/Metro/esbuild; test builds read the global override only when this is true. */
function kairoCloudBuildDefines(env = process.env) {
  const values = kairoCloudBuildValues(env)
  return {
    KAIRO_CLOUD_CONFIGURED_BUILD: JSON.stringify(values.configured),
    KAIRO_CLOUD_API_URL_BUILD: JSON.stringify(values.apiUrl),
    KAIRO_CLOUD_CONNECTOR_URL_BUILD: JSON.stringify(values.connectorUrl),
    KAIRO_CLOUD_TEST_BUILD_OVERRIDE_BUILD: 'false'
  }
}

module.exports = {
  KAIRO_CLOUD_DEFAULT_ORIGIN,
  kairoCloudBuildValues,
  kairoCloudBuildDefines
}
