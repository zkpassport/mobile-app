import React, { useCallback, useEffect, useState } from "react"
import { AppState, Platform } from "react-native"
import {
  Camera,
  type CameraRuntimeError,
  useCameraDevice,
  useCameraFormat,
} from "react-native-vision-camera"

type FaceMatchCameraProps = {
  cameraRef: React.RefObject<Camera | null>
  onReadyChange?: (ready: boolean) => void
  onError: (error: CameraRuntimeError) => void
  width: any
  height: any
  scale?: number
}

export default function FaceMatchCamera(props: FaceMatchCameraProps) {
  const { cameraRef, onReadyChange, onError, width, height, scale = 1.1 } = props

  const device = useCameraDevice("front")

  // On Android the camera library keeps the camera open in the background unless isActive is false
  const [appState, setAppState] = useState(AppState.currentState)
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState)
    return () => subscription.remove()
  }, [])

  const handleCameraReady = useCallback(() => {
    console.log("[FM] Vision Camera ready")
    onReadyChange?.(true)
  }, [onReadyChange])

  const format = useCameraFormat(device, [
    { fps: 30 },
    { videoResolution: { width: 640, height: 480 } },
  ])

  const video = Platform.OS === "ios"
  const mirror = false

  if (!device) {
    return null
  }

  return (
    <Camera
      ref={cameraRef}
      device={device}
      isActive={appState !== "background"}
      format={format}
      style={{
        width,
        height,
        alignItems: "center",
        justifyContent: "center",
        position: "absolute",
        left: -2,
        top: -2,
        transform: [{ scale }, { scaleX: mirror ? -1 : 1 }],
      }}
      photo={true}
      onInitialized={handleCameraReady}
      onError={onError}
      video={video}
    />
  )
}
