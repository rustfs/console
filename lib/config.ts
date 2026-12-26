import type { SiteConfig } from "@/types/config"
import {
  createDefaultConfig,
  getCurrentBrowserConfig,
  getServerDefaultConfig,
  getStoredHostConfig,
  fetchVersionConfigFromServer,
} from "./config-helpers"
import { applyConsoleEndpoints, InvalidConsoleEndpointError } from "./console-endpoints"
import { handleConfigError } from "./error-handler"
import { logger } from "./logger"

let configCache: SiteConfig | null = null
let configCacheTime = 0
let configPromise: Promise<SiteConfig> | null = null
const CACHE_DURATION = 60000

function loadRuntimeConfig(): SiteConfig | null {
  try {
    const serverHost =
      process.env.NEXT_PUBLIC_SERVER_HOST ||
      (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/rustfs\/admin\/v3$/, "")

    if (serverHost) {
      // Deployments that already supplied both build-time endpoints send STS through S3 by default.
      const defaults = createDefaultConfig(serverHost, process.env.NEXT_PUBLIC_S3_ENDPOINT || serverHost)
      return {
        ...defaults,
        api: {
          baseURL: process.env.NEXT_PUBLIC_API_BASE_URL || defaults.api.baseURL,
        },
        session: process.env.NEXT_PUBLIC_SESSION_DURATION_SECONDS
          ? {
              durationSeconds: Number(process.env.NEXT_PUBLIC_SESSION_DURATION_SECONDS),
            }
          : undefined,
        release:
          process.env.NEXT_PUBLIC_VERSION && process.env.NEXT_PUBLIC_RELEASE_DATE
            ? {
                version: process.env.NEXT_PUBLIC_VERSION,
                date: process.env.NEXT_PUBLIC_RELEASE_DATE,
              }
            : undefined,
      }
    }
  } catch (error) {
    const configError = handleConfigError(error, "runtime config loading")
    logger.warn("Failed to load runtime config:", configError.message)
  }
  return null
}

export const configManager = {
  loadRuntimeConfig,

  async loadConfig(): Promise<SiteConfig> {
    const now = Date.now()
    if (configCache && now - configCacheTime < CACHE_DURATION) {
      return configCache
    }
    if (configPromise) {
      return configPromise
    }

    configPromise = (async () => {
      let config: SiteConfig

      const runtimeConfig = this.loadRuntimeConfig()
      if (runtimeConfig) {
        config = runtimeConfig
      } else {
        const storedResult = getStoredHostConfig()
        if (storedResult.config) {
          config = storedResult.config
        } else {
          const browserResult = getCurrentBrowserConfig()
          if (browserResult.config) {
            config = browserResult.config
          } else {
            const defaultResult = getServerDefaultConfig()
            config = defaultResult.config!
          }
        }
      }

      config = applyConsoleEndpoints(config, !!runtimeConfig)

      try {
        const serverConfig = await fetchVersionConfigFromServer(config.serverHost)
        if (serverConfig?.version && serverConfig?.date) {
          config = {
            ...config,
            release: {
              version: serverConfig.version,
              date: serverConfig.date,
            },
          }
        }
      } catch (error) {
        logger.warn("Failed to get release info from server:", error)
      }

      configCache = config
      configCacheTime = Date.now()
      return config
    })()

    try {
      return await configPromise
    } finally {
      configPromise = null
    }
  },

  // Both providers wait for this configuration. The outer API provider displays errors
  // without expiring an existing session when a deployment needs correcting.
  async loadSessionConfig(onError?: (error: InvalidConsoleEndpointError) => void) {
    try {
      return await this.loadConfig()
    } catch (error) {
      if (!(error instanceof InvalidConsoleEndpointError)) throw error
      onError?.(error)
      return null
    }
  },

  clearCache() {
    configCache = null
    configCacheTime = 0
    configPromise = null
  },

  async hasValidConfig(): Promise<boolean> {
    const config = await this.loadConfig()
    return !!(config?.serverHost && config?.api?.baseURL)
  },
}
