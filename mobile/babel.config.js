module.exports = function (api) {
  api.cache.using(
    () =>
      `${process.env.KAIRO_CLOUD_CONFIGURED ?? ''}|${process.env.KAIRO_CLOUD_API_URL ?? ''}|${process.env.KAIRO_CLOUD_CONNECTOR_URL ?? ''}`
  )
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      './scripts/babel-plugin-lucide-direct-imports.cjs',
      './scripts/babel-plugin-kairo-cloud-defines.cjs'
    ]
  }
}
