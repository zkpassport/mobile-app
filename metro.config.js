// Learn more https://docs.expo.io/guides/customizing-metro
const { getDefaultConfig } = require("expo/metro-config")

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname)

// The Regula licence is a binary file bundled as an asset and read at runtime
config.resolver.assetExts.push("license")

// To fix an issue with obsidion bridge
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "ws") {
    return {
      type: "empty",
    }
  }
  return context.resolveRequest(context, moduleName, platform)
}

module.exports = config
