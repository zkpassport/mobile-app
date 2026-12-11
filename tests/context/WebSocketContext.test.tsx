import React from "react"
import { render, act, waitFor } from "@testing-library/react-native"
import { WebSocketProvider, useWebSocket } from "@/context/WebSocketContext"
import { ErrorProvider, useError } from "@/context/ErrorContext"
import { StorageProvider } from "@/context/StorageContext"
import { SettingsProvider } from "@/context/SettingsContext"
import { Bridge } from "@obsidion/bridge"

const storage = global.__TEST_STORAGE__

// Test fixtures
const FIXTURES = {
  DOMAIN: "example.com",
  TOPIC: "test-topic",
  PUBKEY_HEX: "02d3ff5e5db7c48c34880bc11e8b457a4b9a6bf2a2f545cf575eb941b08f04adc4",
  VERIFIED_ORIGIN: "https://popup.example.com",
}

// Private key 1 and its public key: a valid pair the bridge can derive a shared secret from
const seedStoredSession = async (origin: string | undefined) =>
  storage.setItem(
    "@zkpassport:bridge_requests",
    JSON.stringify([
      {
        pubkey: FIXTURES.PUBKEY_HEX,
        domain: FIXTURES.DOMAIN,
        keyPair: {
          publicKey: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
          privateKey: "0000000000000000000000000000000000000000000000000000000000000001",
        },
        origin,
      },
    ]),
  )

global.fetch = jest.fn()

const renderWebSocketProvider = async () => {
  let webSocketContext: any
  let errorContext: any

  const TestComponent = () => {
    webSocketContext = useWebSocket()
    errorContext = useError()
    return null
  }

  render(
    <StorageProvider implementation={storage}>
      <ErrorProvider>
        <SettingsProvider>
          <WebSocketProvider>
            <TestComponent />
          </WebSocketProvider>
        </SettingsProvider>
      </ErrorProvider>
    </StorageProvider>,
  )

  await waitFor(() => {
    expect(webSocketContext).toBeDefined()
    expect(errorContext).toBeDefined()
  })

  return { webSocketContext, errorContext }
}

const getAPICallBody = () => {
  const calls = (global.fetch as jest.Mock).mock.calls
  if (calls.length === 0) return null
  return JSON.parse(calls[calls.length - 1][1].body)
}

// Reports are sent in the background, so they land after the call that triggered them.
const waitForAPICallBody = async () => {
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  return getAPICallBody()
}

describe("WebSocketContext", () => {
  let webSocketContext: any
  let errorContext: any

  beforeAll(() => {
    // Only a release build sends reports on its own
    ;(global as any).__DEV__ = false
  })

  beforeEach(async () => {
    ;(global.fetch as jest.Mock).mockClear()

    const { webSocketContext: _webSocketContext, errorContext: _errorContext } =
      await renderWebSocketProvider()
    webSocketContext = _webSocketContext
    errorContext = _errorContext

    // Enable error reporting consent
    await act(async () => errorContext.setErrorReportingConsent(true))
  })

  it("should not report errors if consent is not enabled", async () => {
    await act(async () => errorContext.setErrorReportingConsent(false))
    await waitFor(() => {
      expect(errorContext.hasErrorReportingConsent).toBe(false)
    })

    await act(async () => {
      try {
        await webSocketContext.scan(FIXTURES.DOMAIN, FIXTURES.TOPIC, "0x123")
        // Expected to throw
      } catch {}
    })

    expect(getAPICallBody()).toBeNull()

    await act(async () => errorContext.setErrorReportingConsent(true))
  })

  it("should handle Error error objects", async () => {
    // Let Bridge.join fail naturally with the "Point invalid: not on curve" error
    // This happens because the pubkey is not a valid secp256k1 curve point
    await act(async () => {
      try {
        await webSocketContext.scan(FIXTURES.DOMAIN, FIXTURES.TOPIC, "0x123")
        // Expected to throw
      } catch {}
    })

    // Verify the WebSocket error structure
    const reportedError = await waitForAPICallBody()
    expect(reportedError.message).toBe("Failed to connect to bridge")
    expect(reportedError.error_type).toBe("WEBSOCKET_ERROR")
    expect(reportedError.error_subtype).toBe("CONNECTION_FAILED")
    expect(reportedError.context.domain).toBe(FIXTURES.DOMAIN)

    expect(reportedError.context.error_details?.name).toBe("Error")
    expect(reportedError.context.error_details?.message).toContain("bad point: not on curve")
  })

  it("should handle SyntaxError error objects", async () => {
    // Let Bridge.join fail naturally with an invalid bridge URL
    await act(async () => {
      try {
        await webSocketContext.scan(
          FIXTURES.DOMAIN,
          FIXTURES.TOPIC,
          "02d3ff5e5db7c48c34880bc11e8b457a4b9a6bf2a2f545cf575eb941b08f04adc4",
          {
            bridgeUrl: "x://invalid",
          },
        )
        // Expected to throw
      } catch {}
    })

    // Verify the WebSocket error structure
    const reportedError = await waitForAPICallBody()
    expect(reportedError.message).toBe("Failed to connect to bridge")
    expect(reportedError.error_type).toBe("WEBSOCKET_ERROR")
    expect(reportedError.error_subtype).toBe("CONNECTION_FAILED")
    expect(reportedError.context.domain).toBe(FIXTURES.DOMAIN)

    expect(reportedError.context.error_details?.name).toBe("SyntaxError")
    expect(reportedError.context.error_details?.message).toContain("scheme must be either")
  })

  it("resumes a stored session pinned to the origin that was verified", async () => {
    await seedStoredSession(FIXTURES.VERIFIED_ORIGIN)
    const joinSpy = jest.spyOn(Bridge, "join")
    const { webSocketContext: seededContext } = await renderWebSocketProvider()

    await act(async () => {
      try {
        await seededContext.scan(FIXTURES.DOMAIN, FIXTURES.TOPIC, FIXTURES.PUBKEY_HEX, {
          bridgeUrl: "x://invalid",
        })
      } catch {}
    })

    expect(joinSpy).toHaveBeenCalledWith(
      `obsidion:${FIXTURES.PUBKEY_HEX}?d=${FIXTURES.VERIFIED_ORIGIN}`,
      expect.objectContaining({ resume: true }),
    )
    // The options were accepted: the failure is the invalid URL, not the options check
    const reportedError = await waitForAPICallBody()
    expect(reportedError.context.error_details?.message).toContain("scheme must be either")

    joinSpy.mockRestore()
    await storage.removeItem("@zkpassport:bridge_requests")
  })

  it("connects fresh when a stored session has no origin", async () => {
    await seedStoredSession(undefined)
    const joinSpy = jest.spyOn(Bridge, "join")
    const { webSocketContext: seededContext } = await renderWebSocketProvider()

    await act(async () => {
      try {
        await seededContext.scan(FIXTURES.DOMAIN, FIXTURES.TOPIC, FIXTURES.PUBKEY_HEX, {
          bridgeUrl: "x://invalid",
        })
      } catch {}
    })

    expect(joinSpy).toHaveBeenCalledWith(
      `obsidion:${FIXTURES.PUBKEY_HEX}?d=https://${FIXTURES.DOMAIN}`,
      expect.objectContaining({ pinOrigin: false }),
    )

    joinSpy.mockRestore()
    await storage.removeItem("@zkpassport:bridge_requests")
  })

  it("tells the website why a request it can't serve is let go, then disconnects", async () => {
    const bridge = {
      isSecureChannelEstablished: jest.fn().mockReturnValue(true),
      sendMessage: jest.fn().mockResolvedValue(true),
      close: jest.fn(),
      onRawMessage: jest.fn(() => () => {}),
      onConnect: jest.fn(() => () => {}),
      onSecureChannelEstablished: jest.fn(() => () => {}),
      onDisconnect: jest.fn(() => () => {}),
      onError: jest.fn(() => () => {}),
    }
    const join = jest.spyOn(Bridge, "join").mockResolvedValue(bridge as any)
    try {
      await act(async () =>
        webSocketContext.failRequest(
          FIXTURES.DOMAIN,
          FIXTURES.TOPIC,
          FIXTURES.PUBKEY_HEX,
          { devMode: true },
          "No supported ID for this request",
        ),
      )
      expect(join).toHaveBeenCalledTimes(1)
      expect(bridge.sendMessage).toHaveBeenCalledWith("error", {
        error: "No supported ID for this request",
      })
      expect(bridge.close).toHaveBeenCalled()
    } finally {
      join.mockRestore()
    }
  })

  it("tells only a verified website why its request is let go", async () => {
    const bridgeFrom = (origin: string) => ({
      origin,
      isSecureChannelEstablished: jest.fn().mockReturnValue(true),
      sendMessage: jest.fn().mockResolvedValue(true),
      close: jest.fn(),
      onRawMessage: jest.fn(() => () => {}),
      onConnect: jest.fn(() => () => {}),
      onSecureChannelEstablished: jest.fn(() => () => {}),
      onDisconnect: jest.fn(() => () => {}),
      onError: jest.fn(() => () => {}),
    })
    const realFetch = global.fetch
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ project: null }) })
    const fail = () =>
      webSocketContext.failRequest(
        FIXTURES.DOMAIN,
        FIXTURES.TOPIC,
        FIXTURES.PUBKEY_HEX,
        {},
        "No supported ID for this request",
      )
    try {
      const other = bridgeFrom("https://evil.test")
      let join = jest.spyOn(Bridge, "join").mockResolvedValue(other as any)
      await act(fail)
      expect(other.sendMessage).not.toHaveBeenCalled()
      expect(other.close).toHaveBeenCalled()
      join.mockRestore()

      const own = bridgeFrom(`https://${FIXTURES.DOMAIN}`)
      join = jest.spyOn(Bridge, "join").mockResolvedValue(own as any)
      await act(fail)
      expect(own.sendMessage).toHaveBeenCalledWith("error", {
        error: "No supported ID for this request",
      })
      join.mockRestore()
    } finally {
      global.fetch = realFetch
    }
  })
})
