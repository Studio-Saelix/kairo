const { kairoCloudBuildValues } = require('../../config/scripts/build/kairo-cloud-defines.cjs')

// Metro has no `define`, so inline the same compile-time literals electron-vite and the web build use.
module.exports = function kairoCloudBuildDefines({ types }, options = {}) {
  const values = kairoCloudBuildValues(options.env ?? process.env)
  const literals = {
    KAIRO_CLOUD_CONFIGURED_BUILD: values.configured,
    KAIRO_CLOUD_API_URL_BUILD: values.apiUrl,
    KAIRO_CLOUD_CONNECTOR_URL_BUILD: values.connectorUrl,
    KAIRO_CLOUD_TEST_BUILD_OVERRIDE_BUILD: false
  }
  return {
    name: 'kairo-cloud-defines',
    visitor: {
      Identifier(path) {
        if (!Object.hasOwn(literals, path.node.name) || !path.isReferencedIdentifier()) {
          return
        }
        path.replaceWith(types.valueToNode(literals[path.node.name]))
      }
    }
  }
}
