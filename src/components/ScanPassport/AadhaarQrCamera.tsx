import React, { useRef, useState } from "react"
import {
  Animated,
  type GestureResponderEvent,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native"
import { CameraView } from "expo-camera"
import {
  Camera,
  useCameraDevice,
  useCameraFormat,
  useCodeScanner,
} from "react-native-vision-camera"
import { Colors } from "@/constants/Colors"
import { useError } from "@/context/ErrorContext"
import { createCameraError, isSelfRecoveringCameraError } from "@/lib/errorUtils"

const FOCUS_RING_SIZE = 72

type Props = {
  paused: boolean
  onRead: (text: string) => void
}

// On iOS, the multi-camera device at 1x switches to the ultra-wide lens for close focus
export const AadhaarQrCamera: React.FC<Props> = ({ paused, onRead }) => {
  const { width, height } = useWindowDimensions()
  const frameSize = Math.min(width, height) * 0.8
  return (
    <View style={StyleSheet.absoluteFill}>
      {Platform.OS === "ios" ? (
        <IosCamera paused={paused} onRead={onRead} />
      ) : (
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          autofocus="on"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={paused ? undefined : (result) => onRead(result.data)}
        />
      )}
      <View pointerEvents="none" style={styles.overlay}>
        <View style={styles.shade} />
        <View style={{ flexDirection: "row", height: frameSize }}>
          <View style={styles.shade} />
          <View style={{ width: frameSize, height: frameSize }}>
            <View style={[styles.corner, styles.topLeft]} />
            <View style={[styles.corner, styles.topRight]} />
            <View style={[styles.corner, styles.bottomLeft]} />
            <View style={[styles.corner, styles.bottomRight]} />
          </View>
          <View style={styles.shade} />
        </View>
        <View style={styles.shade} />
      </View>
    </View>
  )
}

const IosCamera: React.FC<Props> = ({ paused, onRead }) => {
  const { reportError } = useError()
  const cameraRef = useRef<Camera>(null)
  const device = useCameraDevice("back", {
    physicalDevices: ["ultra-wide-angle-camera", "wide-angle-camera", "telephoto-camera"],
  })
  const format = useCameraFormat(device, [
    { videoResolution: { width: 3840, height: 2160 } },
    { fps: 30 },
  ])
  const codeScanner = useCodeScanner({
    codeTypes: ["qr"],
    onCodeScanned: (codes) => {
      const value = codes[0]?.value
      if (value && !paused) onRead(value)
    },
  })
  const [focusPoint, setFocusPoint] = useState<{ x: number; y: number } | null>(null)
  const focusOpacity = useRef(new Animated.Value(0)).current

  const focus = (event: GestureResponderEvent) => {
    if (!device?.supportsFocus) return
    const point = { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY }
    cameraRef.current?.focus(point).catch(() => {})
    setFocusPoint(point)
    focusOpacity.setValue(1)
    Animated.timing(focusOpacity, {
      toValue: 0,
      duration: 900,
      delay: 300,
      useNativeDriver: true,
    }).start()
  }

  if (!device) return null
  return (
    <View style={StyleSheet.absoluteFill} onTouchEnd={focus}>
      <Camera
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        device={device}
        format={format}
        zoom={device.neutralZoom}
        isActive={!paused}
        codeScanner={codeScanner}
        enableZoomGesture
        onError={(error) => {
          if (!isSelfRecoveringCameraError(error)) {
            void reportError(createCameraError(error, "aadhaar_qr"))
          }
        }}
      />
      {focusPoint && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.focusRing,
            {
              left: focusPoint.x - FOCUS_RING_SIZE / 2,
              top: focusPoint.y - FOCUS_RING_SIZE / 2,
              opacity: focusOpacity,
            },
          ]}
        />
      )}
    </View>
  )
}

const CORNER = 32
const CORNER_WIDTH = 4

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  shade: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.55)",
  },
  corner: {
    position: "absolute",
    width: CORNER,
    height: CORNER,
    borderColor: Colors.dark.tint,
  },
  topLeft: {
    top: 0,
    left: 0,
    borderTopWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderTopLeftRadius: 8,
  },
  topRight: {
    top: 0,
    right: 0,
    borderTopWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderTopRightRadius: 8,
  },
  bottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderBottomLeftRadius: 8,
  },
  bottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderBottomRightRadius: 8,
  },
  focusRing: {
    position: "absolute",
    width: FOCUS_RING_SIZE,
    height: FOCUS_RING_SIZE,
    borderRadius: FOCUS_RING_SIZE / 2,
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
})
