import React, { createContext, useContext, useState, useRef, useEffect, useCallback } from "react"
import { type QueryResult, type ProofResult } from "@zkpassport/utils"
import "react-native-get-random-values"
import { Bridge, BridgeInterface } from "@obsidion/bridge"
import { useError } from "@/context/ErrorContext"
import { reportEvent } from "@/services/EventReportingService"
import { createWebSocketError } from "@/lib/errorUtils"
import { WebSocketError, WebSocketErrorSubType } from "@/types/Error"
import { useSettings } from "./SettingsContext"
import { useStorage } from "./StorageContext"
import { BridgeRequestStorage } from "@/services/BridgeRequest"
import {
  checkOriginTrust,
  createBridgeOriginTracker,
  resolveWebsiteOrigin,
  type BridgeOriginTracker,
  type OriginTrust,
  type OriginTrustBlocked,
} from "@/lib/trustedOrigin"

const DOMAIN_VERIFICATION_TIMEOUT = 60000
const BRIDGE_ORIGIN_REPORT_TIMEOUT = 10000
const BRIDGE_ORIGIN_POLL_INTERVAL = 250

const DOMAIN_FAILURE_REASONS: Record<OriginTrustBlocked, string> = {
  "lookup-failed": "the dashboard project lookup failed",
  "no-project":
    "the origin differs from the domain and the domain has no verified dashboard project",
  "origin-not-allowed":
    "the origin differs from the domain and is not one of the project's allowed origins",
}

async function waitForBridgeOrigin(
  bridge: BridgeInterface,
  tracker: BridgeOriginTracker,
): Promise<string | undefined> {
  const deadline = Date.now() + BRIDGE_ORIGIN_REPORT_TIMEOUT
  const origin = () => resolveWebsiteOrigin(bridge.origin, tracker.report())
  while (!origin() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, BRIDGE_ORIGIN_POLL_INTERVAL))
  }
  return origin()
}

type WebSocketContextType = {
  notifyReject: () => Promise<boolean>
  notifyAccept: () => Promise<boolean>
  notifyProof: (proof: ProofResult) => Promise<boolean>
  notifyDone: (queryResult: QueryResult) => Promise<boolean>
  notifyError: (error: string) => Promise<boolean>
  closeConnection: () => void
  scan: (
    domain: string,
    topic: string,
    pubkeyHex: string,
    options?: {
      keyPairOverride?: { privateKey: Uint8Array; publicKey: Uint8Array }
      bridgeUrl?: string
      devMode?: boolean
    },
    onError?: (error: WebSocketError) => void,
  ) => Promise<BridgeInterface>
  isDomainVerified: boolean
  domainTrust: OriginTrust | null
  /** Connects for a request the app can't serve, tells the website why, and disconnects */
  failRequest: (
    domain: string,
    topic: string,
    pubkeyHex: string,
    options: { bridgeUrl?: string; devMode?: boolean },
    message: string,
  ) => Promise<void>
}

// Create context
const WebSocketContext = createContext<WebSocketContextType | undefined>(undefined)

// Provider component
export const WebSocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { reportError } = useError()
  const { currentPassport } = useSettings()
  const storage = useStorage()
  const [domain, setDomain] = useState<string | undefined>(undefined)
  const [bridge, setBridge] = useState<BridgeInterface | undefined>(undefined)
  const [onBridgeConnectCallbacks, setOnBridgeConnectCallbacks] = useState<(() => void)[]>([])
  const [isDomainVerified, setIsDomainVerified] = useState<boolean>(false)
  const [domainTrust, setDomainTrust] = useState<OriginTrust | null>(null)

  // Store unsubscribe functions for event listeners
  const unsubscribeFunctions = useRef<(() => void)[]>([])
  const bridgeOriginTrackers = useRef(new WeakMap<BridgeInterface, BridgeOriginTracker>())
  const domainVerificationTimeoutRef = useRef<NodeJS.Timeout | number | null>(null)

  // Initialize bridge request storage
  const bridgeStorageRef = useRef<BridgeRequestStorage>(new BridgeRequestStorage(storage))

  useEffect(() => {
    bridgeStorageRef.current.load().catch((error) => {
      console.error("Failed to load bridge requests on mount:", error)
    })
  }, [bridge, domain])

  // Load stored bridge requests and cleanup on unmount
  useEffect(() => {
    console.log("WebSocketProvider mounted")

    return () => {
      console.log("WebSocketProvider unmounted")
      // Clean up any remaining event listeners
      unsubscribeFunctions.current.forEach((unsubscribe) => {
        try {
          unsubscribe()
        } catch (error) {
          console.warn("WebSocket: Error during event listener cleanup:", error)
        }
      })
      unsubscribeFunctions.current = []
      // Clear any pending timeout
      if (domainVerificationTimeoutRef.current) {
        clearTimeout(domainVerificationTimeoutRef.current)
        domainVerificationTimeoutRef.current = null
      }
    }
  }, [])

  const sendMessage = async (
    messageType: "accept" | "reject" | "proof" | "done" | "error",
    data?: any,
    shouldCloseAfter = false,
  ) => {
    if (!bridge) {
      throw createWebSocketError(
        `Cannot send the ${messageType} message: the connection to the website is closed`,
        WebSocketErrorSubType.MESSAGE_SEND_FAILED,
        domain,
      )
    }
    const result = await bridge.sendMessage(messageType, data)
    if (shouldCloseAfter) closeConnection()
    return result
  }

  const closeConnection = useCallback(() => {
    // Clean up event listeners
    unsubscribeFunctions.current.forEach((unsubscribe) => {
      try {
        unsubscribe()
      } catch (error) {
        console.warn("WebSocket: Error during event listener cleanup:", error)
      }
    })
    unsubscribeFunctions.current = []

    // Clear any pending timeout
    if (domainVerificationTimeoutRef.current) {
      clearTimeout(domainVerificationTimeoutRef.current)
      domainVerificationTimeoutRef.current = null
    }

    setBridge(undefined)
    setDomain(undefined)

    try {
      bridge?.close()
    } catch (error) {
      const wsError = createWebSocketError(
        "Failed to close WebSocket connection",
        WebSocketErrorSubType.CONNECTION_CLOSE_FAILED,
        domain,
        error,
      )
      reportError(wsError, null, currentPassport)
    }
  }, [bridge, domain, currentPassport, reportError])

  const notifyReject = () => sendMessage("reject", undefined, true)
  const notifyAccept = () => sendMessage("accept")
  const notifyProof = (result: ProofResult) => sendMessage("proof", result)
  const notifyDone = (result: QueryResult) => sendMessage("done", result, true)
  const notifyError = (error: string) => sendMessage("error", { error })

  const scan = async (
    domain: string,
    _topic: string,
    pubkeyHex: string,
    options?: { bridgeUrl?: string; devMode?: boolean },
  ): Promise<BridgeInterface> => {
    setIsDomainVerified(false)
    setDomainTrust(null)
    setDomain(domain)
    setOnBridgeConnectCallbacks([])

    const isOriginLocal = /localhost|192\.168\.|127\.0/.test(domain)
    const claimedOrigin = isOriginLocal ? `http://${domain}` : `https://${domain}`

    // Check if we have a previous connection with this pubkey
    const storedSession = bridgeStorageRef.current.findSession(pubkeyHex, domain)
    const isResumingSession = !!storedSession

    // On resume the bridge pins the session to the origin in this string, so use the
    // origin we verified last time rather than the one the website claims
    const connectionString = `obsidion:${pubkeyHex}?d=${storedSession?.origin ?? claimedOrigin}`

    let _bridge: BridgeInterface
    try {
      // Join bridge and resume existing session if we have a stored keypair
      // Handshake is not sent because session is assumed to be already established
      if (storedSession) {
        _bridge = await Bridge.join(connectionString, {
          resume: true,
          keyPair: storedSession.keyPair,
          bridgeUrl: options?.bridgeUrl,
          originOnConnect: true,
        })
        console.info("Successfully resumed bridge session")
      } else {
        // Join bridge and create a new session
        // Persist the session keypair in onSecureChannelEstablished
        _bridge = await Bridge.join(connectionString, {
          bridgeUrl: options?.bridgeUrl,
          originOnConnect: true,
          pinOrigin: false,
        })
      }
    } catch (error) {
      console.warn("Error joining WebSocket bridge:", error)
      const wsError = createWebSocketError(
        "Failed to connect to bridge",
        WebSocketErrorSubType.CONNECTION_FAILED,
        domain,
        // TODO: This error needs to be fixed in @obsidion/bridge
        error,
      )
      await reportError(wsError, null, currentPassport)
      closeConnection()
      throw wsError
    }
    setBridge(_bridge)
    const originTracker = createBridgeOriginTracker()
    bridgeOriginTrackers.current.set(_bridge, originTracker)

    // Clear any existing event listeners before setting up new ones
    unsubscribeFunctions.current.forEach((unsubscribe) => {
      try {
        unsubscribe()
      } catch (error) {
        console.warn("Error cleaning up event listeners:", error)
      }
    })
    unsubscribeFunctions.current = []

    // Set up event listeners and store unsubscribe functions
    unsubscribeFunctions.current.push(_bridge.onRawMessage(originTracker.onRawMessage))
    unsubscribeFunctions.current.push(
      _bridge.onConnect(async () => {
        console.info("WebSocket: Bridge connected")
        await Promise.all(onBridgeConnectCallbacks.map((callback) => callback()))
      }),
    )

    // Domain verification timeout handling
    if (domainVerificationTimeoutRef.current) {
      clearTimeout(domainVerificationTimeoutRef.current)
      domainVerificationTimeoutRef.current = null
    }
    domainVerificationTimeoutRef.current = setTimeout(async () => {
      if (!_bridge.isSecureChannelEstablished()) {
        // The user sees this message; the subtype tells the report that it timed out
        const wsError = createWebSocketError(
          "There was an issue verifying the connection to the website. Please try again.",
          WebSocketErrorSubType.DOMAIN_VERIFICATION_TIMEOUT,
          domain,
          { bridgeConnected: _bridge.isBridgeConnected(), bridgeOrigin: originTracker.report() },
        )
        await reportError(wsError, null, currentPassport)
        closeConnection()
      }
    }, DOMAIN_VERIFICATION_TIMEOUT)

    unsubscribeFunctions.current.push(
      _bridge.onSecureChannelEstablished(async () => {
        if (domainVerificationTimeoutRef.current) {
          clearTimeout(domainVerificationTimeoutRef.current)
          domainVerificationTimeoutRef.current = null
        }
        console.info("WebSocket: Secure channel established")

        if (isResumingSession) {
          setIsDomainVerified(true)
          return
        }

        // Trust the bridge-reported real origin (server-observed Origin header)
        const realOrigin = await waitForBridgeOrigin(_bridge, originTracker)
        const trust = await checkOriginTrust(realOrigin, domain)
        setIsDomainVerified(trust.trusted)
        setDomainTrust(trust)

        if (trust.trusted) {
          await bridgeStorageRef.current.storeSession(_bridge, pubkeyHex, domain, realOrigin)
          console.info("Stored bridge keypair for future resume")
        } else if (options?.devMode) {
          console.warn(`Dev mode: origin ${realOrigin} is not trusted for domain ${domain}`)
        } else if (trust.status === "unverified") {
          console.warn(`No origin to verify for domain ${domain}: ${trust.outcome}`)
          reportEvent(
            "domain_unverified",
            { domain, outcome: trust.outcome, bridge_origin: originTracker.report() },
            pubkeyHex,
          )
        } else {
          console.warn(`Origin ${realOrigin} is not trusted for domain ${domain}: ${trust.outcome}`)
          const wsError = createWebSocketError(
            `Domain verification failed: ${DOMAIN_FAILURE_REASONS[trust.outcome]}`,
            trust.outcome === "lookup-failed"
              ? WebSocketErrorSubType.DOMAIN_VERIFICATION_LOOKUP_FAILED
              : WebSocketErrorSubType.DOMAIN_VERIFICATION_FAILED,
            domain,
            {
              outcome: trust.outcome,
              realOrigin: realOrigin ?? null,
              originHost: trust.originHost,
              domainHost: trust.domainHost,
              bridgeOrigin: originTracker.report(),
            },
          )
          await reportError(wsError, null, currentPassport)
          closeConnection()
        }
      }),
    )
    unsubscribeFunctions.current.push(
      _bridge.onDisconnect(() => {
        // TODO: If the websocket is disconnected, it will automatically attempt to reconnect,
        // but maybe we should also let the user know?
        console.info("WebSocket disconnected")
      }),
    )
    unsubscribeFunctions.current.push(
      _bridge.onError(async (error: any) => {
        // The bridge reports some errors as plain strings
        const bridgeError: Error = typeof error === "string" ? new Error(error) : error

        // Ignore this error: it's caused by the user pressing cancel before a secure channel is established,
        // resulting in a cancel event message being sent before it's possible to send messages
        if (bridgeError.message?.includes("Secure channel not established")) return

        // NOTE: Initial connection errors (i.e. unable to connect to the bridge) are also caught here
        // Not console.error: that would send a second report next to the typed one below
        console.warn(`A website connection error occured: ${bridgeError.message ?? bridgeError}`)

        // A stored session that no longer works would fail again on every rescan,
        // so drop it and let the next scan connect fresh
        if (isResumingSession) {
          await bridgeStorageRef.current.remove(pubkeyHex, domain)
        }

        const wsError = createWebSocketError(
          "WebSocket bridge error",
          WebSocketErrorSubType.BRIDGE_ERROR,
          domain,
          bridgeError,
        )
        await reportError(wsError, null, currentPassport)
        closeConnection()
      }),
    )
    return _bridge
  }

  const failRequest = async (
    domain: string,
    topic: string,
    pubkeyHex: string,
    options: { bridgeUrl?: string; devMode?: boolean },
    message: string,
  ) => {
    const _bridge = await scan(domain, topic, pubkeyHex, options)
    const deadline = Date.now() + DOMAIN_VERIFICATION_TIMEOUT
    while (!_bridge.isSecureChannelEstablished()) {
      if (Date.now() > deadline) throw new Error("The website did not connect in time")
      await new Promise((resolve) => setTimeout(resolve, BRIDGE_ORIGIN_POLL_INTERVAL))
    }
    try {
      // Why a request failed says something about the user's IDs: only the website the request
      // names is told, once its origin is verified
      if (!options.devMode) {
        const tracker = bridgeOriginTrackers.current.get(_bridge) ?? createBridgeOriginTracker()
        const trust = await checkOriginTrust(await waitForBridgeOrigin(_bridge, tracker), domain)
        if (!trust.trusted) {
          console.warn(`Request failure not sent: origin not trusted (${trust.outcome})`)
          return
        }
      }
      await _bridge.sendMessage("error", { error: message })
    } finally {
      closeConnection()
      _bridge.close()
    }
  }

  return (
    <WebSocketContext.Provider
      value={{
        scan,
        isDomainVerified,
        domainTrust,
        notifyAccept,
        notifyReject,
        notifyError,
        notifyProof,
        notifyDone,
        closeConnection,
        failRequest,
      }}
    >
      {children}
    </WebSocketContext.Provider>
  )
}

// Custom hook to use the WebSocket context
export const useWebSocket = () => {
  const context = useContext(WebSocketContext)
  if (context === undefined) {
    throw new Error("useWebSocket must be used within a WebSocketProvider")
  }
  return context
}
