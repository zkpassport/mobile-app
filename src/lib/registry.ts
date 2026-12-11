import { createRegistryClient, type RegistryClient } from "@zkpassport/registry"
import type { SupportedChain } from "@zkpassport/utils"
import { reportEvent } from "@/services/EventReportingService"
import { ErrorType, ZKPassportError } from "@/types/Error"

type RegistryClientOptions = NonNullable<Parameters<typeof createRegistryClient>[1]>

// Set from the developer options; empty means the circuits come from ZKPassport's CDN
let localCircuitsUrl: string | undefined

/**
 * Points every registry client at circuits served from a computer on the same network, for
 * trying circuits that are not published yet (see `serve-circuits` in the circuits repo).
 * Certificates, sanctions and roots still come from the real registry.
 */
export function setLocalCircuitsUrl(url: string | undefined) {
  // A development build only: nothing checks the circuits it serves, and a release build's user
  // persuaded to set one would run, and send their data to, someone else's circuits
  localCircuitsUrl = __DEV__ ? url?.trim().replace(/\/+$/, "") || undefined : undefined
}

export function getLocalCircuitsUrl(): string | undefined {
  return localCircuitsUrl
}

export function localCircuitsRegistryOptions(baseUrl: string): RegistryClientOptions {
  return {
    circuitManifestUrlGenerator: (_chainId, { root, version }) =>
      root
        ? `${baseUrl}/by-root/${root}/manifest.json`
        : `${baseUrl}/by-version/${version}/manifest.json`,
    packagedCircuitUrlGenerator: (_chainId, hash) => `${baseUrl}/by-hash/${hash}.json`,
  }
}

/** The registry client for a chain, honouring the local circuits URL when one is set */
export function createAppRegistryClient(chain: SupportedChain): RegistryClient {
  return withDownloadErrors(
    createRegistryClient(
      chain,
      localCircuitsUrl ? localCircuitsRegistryOptions(localCircuitsUrl) : undefined,
    ),
  )
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return "unknown"
  }
}

function toDownloadError(error: unknown): unknown {
  if (!(error instanceof Error) || error.name !== "RegistryRequestTimeoutError") return error
  const { url, timeoutMs } = error as Error & { url?: string; timeoutMs?: number }
  const host = url ? hostOf(url) : "unknown"
  reportEvent("registry_request_timed_out", { host, timeout_ms: timeoutMs })
  return new ZKPassportError(error.message, ErrorType.DOWNLOAD_ERROR, "timeout", {
    host,
    timeout_ms: timeoutMs,
  })
}

function withDownloadErrors(client: RegistryClient): RegistryClient {
  return new Proxy(client, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== "function") return value
      return (...args: unknown[]) => {
        const result = value.apply(target, args)
        return result instanceof Promise
          ? result.catch((error: unknown) => {
              throw toDownloadError(error)
            })
          : result
      }
    },
  })
}
