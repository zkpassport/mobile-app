package app.zkpassport.zkpassport.mrzscan

import app.zkpassport.zkpassport.BuildConfig
import app.zkpassport.zkpassport.mrzscan.OpenCVImagePreprocessor

import android.util.Log

/**
 * Configuration for MRZ scanning with enhanced processing options
 */
object MRZScanConfig {
    
    // Feature flags
    var enablePreprocessing = true
    var enableMLKitAlternation = true  // Enable alternating between Tesseract and ML Kit
    var enableVisionMRZDetection = true  // Enable dynamic MRZ region detection using MLKit
    
    // Image preprocessing - OPTIMIZED DEFAULTS (OpenCV)
    var preprocessingConfig = OpenCVImagePreprocessor.PreprocessingConfig(
        convertToGrayscale = true,
        binarize = true,                  // Adaptive threshold
        scaleToDPI = true,
        applyMorphology = true
    )
    
    // Performance tuning
    var frameSkipCount = 1 
    var maxImageWidth = 1980  // Resize if larger (reduced from 1920 for better performance)
    var maxImageHeight = 1080   // Reduced from 1080 for better performance
    var minProcessingIntervalMs = 50L  // Minimum time between OCR operations
    
    var adaptiveProcessingInterval = true  // Automatically adjust minProcessingIntervalMs based on pool size
    
    // Base interval for adaptive calculation (used when pool size = 1)
    private const val BASE_PROCESSING_INTERVAL_MS = 50L
    
    // UI/UX settings
    var showProcessingStatus = true
    var hapticFeedbackEnabled = true
    
    // Camera settings
    // The scan screen is portrait, and CameraX reads this size in the screen's orientation.
    // A landscape size here matches no camera size, and some phones then fall back to square frames.
    var cameraResolutionWidth = 1080
    var cameraResolutionHeight = 1920
    
    // Debug options
    var enableDebugLogging = BuildConfig.DEBUG
    var showDebugImageView = BuildConfig.DEBUG  // Show processed image in debug view
    var imageRotation = 90f  // Rotation angle for camera image (0, 90, 180, 270) - applied before OCR processing
    
    // Screen management
    var keepScreenAwake = true  // Keep screen awake during camera scanning to prevent sleep interruption
    
    // MRZ text overlay
    var enableMRZOverlay = true      // Show real-time MRZ text overlay on camera preview
    var overlayTextSize = 10f        // Text size for MRZ overlay (in sp)
    var overlayTextColor = android.graphics.Color.GREEN  // Color for MRZ overlay text
    var showPlaceholderMRZ = true    // Show placeholder MRZ when no real MRZ is detected

    fun applyBinarizedLowConfidenceMode() {
        frameSkipCount = 0
        preprocessingConfig = OpenCVImagePreprocessor.PreprocessingConfig(
            convertToGrayscale = true,
            binarize = true,
            scaleToDPI = true,
            applyMorphology = true
        )
    }
    
    /**
     * Calculate optimal processing interval based on pool size
     * More engines = shorter interval to keep them all busy
     */
    fun calculateOptimalInterval(poolSize: Int): Long {
        if (!adaptiveProcessingInterval || poolSize <= 0) {
            return BASE_PROCESSING_INTERVAL_MS
        }
        
        // Calculate interval inversely proportional to pool size
        val calculatedInterval = BASE_PROCESSING_INTERVAL_MS / poolSize
        
        // Ensure we don't go below a minimum threshold (50ms = 20 fps max)
        // to prevent overwhelming the system
        return calculatedInterval.coerceAtLeast(50L)
    }
    
    /**
     * Update processing interval based on actual pool size
     * Called after pool initialization
     */
    fun updateIntervalForPoolSize(poolSize: Int) {
        if (adaptiveProcessingInterval) {
            val oldInterval = minProcessingIntervalMs
            minProcessingIntervalMs = calculateOptimalInterval(poolSize)
            
            if (enableDebugLogging) {
                Log.i("MRZScanConfig", 
                    "Adaptive interval: ${oldInterval}ms -> ${minProcessingIntervalMs}ms for $poolSize engines " +
                    "(~${1000 / minProcessingIntervalMs} frames/sec)")
            }
        }
    }
}
