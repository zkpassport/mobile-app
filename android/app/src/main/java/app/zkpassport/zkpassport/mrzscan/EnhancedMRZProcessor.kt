package app.zkpassport.zkpassport.mrzscan

import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.util.concurrent.atomic.AtomicInteger

import kotlin.math.max

/**
 * Prepares each camera frame, reads its text with ML Kit or Tesseract in turn, and finds the MRZ
 * in it.
 */
class EnhancedMRZProcessor(private val context: Context, private val documentType: String? = null) {

    companion object {
        private const val TAG = "EnhancedMRZProcessor"
    }

    // Use OpenCV for preprocessing
    private val openCvPreprocessor: OpenCVImagePreprocessor by lazy {
        OpenCVImagePreprocessor(documentType)
    }

    private val consensus = MRZConsensus()

    // OCR engines
    private var tesseractEngine: TesseractOcrEngine? = null
    private var mlKitEngine: MLKitOcrEngine? = null

    // Frame sequencing for parallel processing and engine alternation
    private val frameSequence = AtomicInteger(0)
    private val lastProcessedSequence = AtomicInteger(0)
    private val frameCounter = AtomicInteger(0)

    // Main thread handler for callbacks
    private val mainHandler = Handler(Looper.getMainLooper())

    private fun debug(message: String) {
        if (MRZScanConfig.enableDebugLogging) {
            Log.d(TAG, message)
        }
    }

    /**
     * Initialize the processor
     */
    fun initialize() {
        // Initialize Tesseract engine
        try {
            if (tesseractEngine == null) {
                tesseractEngine = TesseractEngineManager.getEngine(context)
                debug("Tesseract OCR engine acquired: ${tesseractEngine != null}")
                debug("Engine status: ${TesseractEngineManager.getStatus()}")
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to acquire Tesseract engine: ${e.message}")
        }

        // Initialize ML Kit engine
        try {
            if (mlKitEngine == null) {
                mlKitEngine = MLKitOcrEngine(context)
                val mlKitInitialized = mlKitEngine?.initialize() ?: false
                debug("ML Kit OCR engine initialized: $mlKitInitialized")
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to initialize ML Kit engine: ${e.message}")
        }

        debug("Enhanced MRZ Processor initialized with Tesseract and ML Kit")
    }

    /**
     * Downscale bitmap if it exceeds maximum dimensions to reduce memory/CPU usage
     */
    private fun downscaleBitmapIfNeeded(bitmap: Bitmap): Bitmap {
        val maxWidth = MRZScanConfig.maxImageWidth
        val maxHeight = MRZScanConfig.maxImageHeight

        if (bitmap.width <= maxWidth && bitmap.height <= maxHeight) {
            return bitmap
        }

        val scale = minOf(
            maxWidth.toFloat() / bitmap.width,
            maxHeight.toFloat() / bitmap.height
        )

        val newWidth = (bitmap.width * scale).toInt()
        val newHeight = (bitmap.height * scale).toInt()

        debug("Downscaling bitmap from ${bitmap.width}x${bitmap.height} to ${newWidth}x${newHeight}")

        val downscaled = Bitmap.createScaledBitmap(bitmap, newWidth, newHeight, true)

        // Recycle original if a new bitmap was created
        if (downscaled != bitmap) {
            bitmap.recycle()
        }

        return downscaled
    }

    /**
     * Process a bitmap image for MRZ extraction
     * Thread-safe with frame sequencing for parallel OCR processing
     */
    fun processBitmap(
        bitmap: Bitmap,
        callback: MRZProcessingCallback,
        onProcessedImage: ((Bitmap) -> Unit)? = null
    ) {
        // Assign sequence number for tracking out-of-order results
        val sequence = frameSequence.incrementAndGet()

        debug("Processing bitmap: ${bitmap.width}x${bitmap.height}, sequence: $sequence")

        // Step 0: Downscale bitmap if necessary to reduce memory/CPU usage
        val scaledBitmap = downscaleBitmapIfNeeded(bitmap)

        // Step 1: Preprocess image if enabled
        val processedBitmap = if (MRZScanConfig.enablePreprocessing) {
            // Try OpenCV first, fallback to Leptonica if OpenCV is not available
            val processed = openCvPreprocessor.preprocessImage(scaledBitmap, MRZScanConfig.preprocessingConfig, sequence)
            // Callback with processed image for debug visualization
            onProcessedImage?.invoke(processed)

            // Recycle scaled bitmap if preprocessing created a new one
            if (processed != scaledBitmap) {
                scaledBitmap.recycle()
            }
            processed
        } else {
            // Callback with original image if preprocessing is disabled
            onProcessedImage?.invoke(scaledBitmap)
            debug("Debug image callback invoked with scaled image")
            scaledBitmap
        }

        // Step 2: Run OCR - alternate between Tesseract and ML Kit (if enabled)
        val frameCount = frameCounter.incrementAndGet()
        val useMLKit = MRZScanConfig.enableMLKitAlternation &&
                       mlKitEngine != null &&
                       (frameCount % 2 == 1) // Odd frames use ML Kit, even frames use Tesseract

        debug("Frame $frameCount: Using ${if (useMLKit) "ML Kit" else "Tesseract"} for OCR (alternation=${MRZScanConfig.enableMLKitAlternation})")

        try {
            if (useMLKit && mlKitEngine != null) {
                // Use ML Kit for odd frames
                mlKitEngine?.recognizeAsync(processedBitmap, documentType) { recognizedLines ->
                    try {
                        // Post result processing to main thread for thread-safe callbacks
                        mainHandler.post {
                            processMLKitResult(recognizedLines, callback, sequence, "MLKit")
                        }
                    } finally {
                        // Always recycle the processed bitmap after OCR completes
                        if (!processedBitmap.isRecycled) {
                            processedBitmap.recycle()
                            debug("Processed bitmap recycled after ML Kit OCR (sequence: $sequence)")
                        }
                    }
                } ?: run {
                    // Fallback to Tesseract if ML Kit is not available
                    debug("ML Kit not available, falling back to Tesseract")
                    useTesseractFallback(processedBitmap, documentType, callback, sequence)
                }
            } else {
                // Use Tesseract for even frames or if ML Kit is not available
                tesseractEngine?.recognizeAsync(processedBitmap, documentType) { recognizedLines ->
                    try {
                        // Post result processing to main thread for thread-safe callbacks
                        mainHandler.post {
                            processTesseractResult(recognizedLines, callback, sequence, "Tesseract")
                        }
                    } finally {
                        // Always recycle the processed bitmap after OCR completes
                        if (!processedBitmap.isRecycled) {
                            processedBitmap.recycle()
                            debug("Processed bitmap recycled after Tesseract OCR (sequence: $sequence)")
                        }
                    }
                } ?: run {
                    mainHandler.post {
                        callback.onError(Exception("No OCR engine initialized"))
                    }
                }
            }
        } catch (e: Exception) {
            // Clean up bitmap on error
            if (!processedBitmap.isRecycled) {
                processedBitmap.recycle()
            }
            mainHandler.post {
                callback.onError(e)
            }
            Log.e(TAG, "Error processing bitmap: ${e.message}")
        }
    }

    /**
     * Fallback method to use Tesseract when ML Kit is not available
     */
    private fun useTesseractFallback(
        processedBitmap: Bitmap,
        documentType: String?,
        callback: MRZProcessingCallback,
        sequence: Int
    ) {
        tesseractEngine?.recognizeAsync(processedBitmap, documentType) { recognizedLines ->
            try {
                mainHandler.post {
                    processTesseractResult(recognizedLines, callback, sequence, "Tesseract (fallback)")
                }
            } finally {
                if (!processedBitmap.isRecycled) {
                    processedBitmap.recycle()
                    debug("Processed bitmap recycled after Tesseract fallback (sequence: $sequence)")
                }
            }
        } ?: run {
            if (!processedBitmap.isRecycled) {
                processedBitmap.recycle()
            }
            mainHandler.post {
                callback.onError(Exception("No OCR engine available"))
            }
        }
    }

    /**
     * Reads the MRZ from the OCR lines of one frame. Runs on the main thread.
     * @param sequence Frame sequence number for out-of-order detection
     * @param engineName Name of the OCR engine for debugging
     */
    private fun processTesseractResult(
        lines: List<TesseractOcrEngine.RecognizedLine>,
        callback: MRZProcessingCallback,
        sequence: Int,
        engineName: String = "Tesseract"
    ) {
        // Check for out-of-order results
        val lastSeq = lastProcessedSequence.get()
        if (sequence < lastSeq) {
            debug("⚠️ Out-of-order result: sequence $sequence (last: $lastSeq) - processing anyway")
        }
        lastProcessedSequence.set(max(lastSeq, sequence))

        debug("[$engineName] Processing OCR result with ${lines.size} lines, sequence: $sequence")

        if (lines.isNotEmpty()) {
            callback.onMRZSeen()
        }

        val texts = lines.sortedBy { it.boundingBox?.top ?: 0 }.map { it.text }
        // A line a few characters short still shows the MRZ is in view; only the checks need the exact length
        val mrzLines = texts.mapNotNull(MRZParser::clean).filter { it.length >= 28 && '<' in it }
        if (mrzLines.isEmpty()) {
            callback.onMRZNotFound()
            return
        }

        val mrz = consensus.offer(texts)
        if (mrz != null) {
            callback.onMRZLinesDetected(mrz.lines())
            callback.onMRZExtracted(mrz)
            return
        }

        callback.onMRZLinesDetected(mrzLines)
        callback.onProgressUpdate(consensus.dateLineReads, MRZConsensus.MIN_READS)
        callback.onProcessingFrame()
    }

    /**
     * Process ML Kit OCR results
     * Thread-safe - runs on main thread
     * @param sequence Frame sequence number for out-of-order detection
     * @param engineName Name of the OCR engine for debugging
     */
    private fun processMLKitResult(
        lines: List<MLKitOcrEngine.RecognizedLine>,
        callback: MRZProcessingCallback,
        sequence: Int,
        engineName: String = "MLKit"
    ) {
        // Convert ML Kit results to Tesseract format for unified processing
        val tesseractLines = lines.map { mlKitLine ->
            TesseractOcrEngine.RecognizedLine(
                text = mlKitLine.text,
                boundingBox = mlKitLine.boundingBox
            )
        }

        // Process using the same logic as Tesseract
        processTesseractResult(tesseractLines, callback, sequence, engineName)
    }

    /**
     * Reset the processor state (useful for restarting scanning)
     */
    fun reset() {
        consensus.reset()
        debug("Enhanced MRZ Processor state reset")
    }

    /**
     * Clean up resources
     */
    fun release() {
        try {
            if (tesseractEngine != null) {
                TesseractEngineManager.releaseEngine()
                tesseractEngine = null
                debug("TesseractEngine reference released")
            }
        } catch (e: Exception) {
            Log.w(TAG, "Error releasing TesseractEngine: ${e.message}")
        }

        try {
            if (mlKitEngine != null) {
                mlKitEngine?.close()
                mlKitEngine = null
                debug("MLKitEngine closed and released")
            }
        } catch (e: Exception) {
            Log.w(TAG, "Error releasing MLKitEngine: ${e.message}")
        }

        consensus.reset()
        debug("Enhanced MRZ Processor released")
        debug("Engine status: ${TesseractEngineManager.getStatus()}")
    }

    /**
     * Callback interface
     */
    interface MRZProcessingCallback {
        fun onMRZExtracted(mrz: String)
        fun onMRZSeen()
        fun onMRZNotFound()
        fun onProcessingFrame()
        fun onError(exception: Exception)
        fun onMRZLinesDetected(lines: List<String>)
        fun onProgressUpdate(currentFrames: Int, requiredFrames: Int)
    }
}
