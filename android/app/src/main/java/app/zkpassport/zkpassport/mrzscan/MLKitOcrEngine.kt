package app.zkpassport.zkpassport.mrzscan

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.util.Log
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import kotlinx.coroutines.*

/**
 * ML Kit-based OCR engine for MRZ recognition
 * Uses Google's ML Kit Text Recognition API optimized for Latin script
 */
class MLKitOcrEngine(private val context: Context) {
    
    data class RecognizedLine(
        val text: String,
        val boundingBox: Rect?
    )
    
    private var textRecognizer: TextRecognizer? = null
    private var isInitialized: Boolean = false
    
    // Coroutine scope for async operations
    private val ocrScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    
    private fun debug(message: String) {
        if (MRZScanConfig.enableDebugLogging) {
            Log.d(TAG, message)
        }
    }
    
    companion object {
        private const val TAG = "MLKitOcrEngine"
    }
    
    /**
     * Initialize ML Kit text recognizer
     */
    fun initialize(): Boolean {
        if (isInitialized && textRecognizer != null) {
            debug("ML Kit already initialized, skipping")
            return true
        }
        
        return try {
            // Close any existing instance first
            close()
            
            // Create text recognizer with Latin script options (optimized for MRZ)
            val options = TextRecognizerOptions.Builder()
                .build()
            
            textRecognizer = TextRecognition.getClient(options)
            isInitialized = true
            debug("ML Kit text recognizer successfully initialized")
            true
        } catch (e: Exception) {
            Log.e(TAG, "Error initializing ML Kit text recognizer", e)
            isInitialized = false
            false
        }
    }
    
    /**
     * Asynchronous text recognition matching the interface expected by EnhancedMRZProcessor
     */
    fun recognizeAsync(bitmap: Bitmap, documentType: String? = null, callback: (List<RecognizedLine>) -> Unit) {
        val recognizer = textRecognizer
        if (recognizer == null || !isInitialized) {
            Log.w(TAG, "ML Kit text recognizer not initialized")
            callback(emptyList())
            return
        }
        
        ocrScope.launch {
            try {
                val inputImage = InputImage.fromBitmap(bitmap, 0)
                
                val visionText = recognizeTextSync(recognizer, inputImage)
                
                val results = if (visionText != null) {
                    extractMRZLines(visionText)
                } else {
                    emptyList()
                }
                
                // Check if coroutine is still active before callback
                if (isActive) {
                    withContext(Dispatchers.Main) {
                        callback(results)
                    }
                }
            } catch (e: CancellationException) {
                debug("ML Kit recognition task was cancelled")
            } catch (e: Exception) {
                Log.e(TAG, "Error in async ML Kit recognition", e)
                if (isActive) {
                    withContext(Dispatchers.Main) {
                        callback(emptyList())
                    }
                }
            }
        }
    }
    
    /**
     * Perform synchronous text recognition using ML Kit
     */
    private suspend fun recognizeTextSync(recognizer: TextRecognizer, inputImage: InputImage): Text? {
        return suspendCancellableCoroutine { continuation ->
            recognizer.process(inputImage)
                .addOnSuccessListener { visionText ->
                    if (continuation.isActive) {
                        continuation.resume(visionText) { _, _, _ -> }
                    }
                }
                .addOnFailureListener { e ->
                    Log.e(TAG, "ML Kit text recognition failed", e)
                    if (continuation.isActive) {
                        continuation.resume(null) { _, _, _ -> }
                    }
                }
                .addOnCanceledListener {
                    if (continuation.isActive) {
                        continuation.resume(null) { _, _, _ -> }
                    }
                }
        }
    }
    
    /**
     * Extract MRZ-like lines from ML Kit recognition results
     */
    private fun extractMRZLines(visionText: Text): List<RecognizedLine> {
        val results = mutableListOf<RecognizedLine>()
        
        // Process each text block
        for (block in visionText.textBlocks) {
            // Process lines within the block
            for (line in block.lines) {
                var text = line.text.trim().uppercase()
                
                // ML Kit specific preprocessing to handle common issues
                text = preprocessMLKitText(text)
                
                // Filter out non-MRZ lines (MRZ lines typically contain < and are uppercase)
                if (text.length >= 10 && containsMRZCharacters(text)) {
                    results.add(
                        RecognizedLine(
                            text = text,
                            boundingBox = line.boundingBox
                        )
                    )
                    
                    debug("ML Kit recognized line: '$text'")
                }
            }
        }
        
        // Sort by vertical position (top to bottom)
        results.sortBy { it.boundingBox?.top ?: 0 }
        return results
    }
    
    /**
     * Preprocess ML Kit text to handle common recognition issues
     */
    private fun preprocessMLKitText(text: String): String {
        var processed = text
        
        // Remove all internal whitespace (ML Kit often adds spaces where there shouldn't be any)
        processed = processed.replace(" ", "")
        
        // Common ML Kit character confusions in MRZ context
        processed = processed
            .replace("«", "<<")  // Sometimes recognizes << as «
            .replace("»", ">>")  // Sometimes recognizes >> as »
            .replace(">", "<")   // MRZ uses < not >
            .replace(".", "<")   // Sometimes dots are recognized instead of <
            .replace(",", "<")   // Sometimes commas are recognized instead of <
            .replace("'", "")    // Remove apostrophes that shouldn't be there
            .replace("\"", "")   // Remove quotes
            .replace("-", "")    // Remove hyphens except in specific positions
        
        return processed
    }
    
    /**
     * Check if text contains MRZ characters
     * More lenient for ML Kit as it might miss some characters
     */
    private fun containsMRZCharacters(text: String): Boolean {
        val validChars = setOf(
            '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
            'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J',
            'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T',
            'U', 'V', 'W', 'X', 'Y', 'Z', '<'
        )
        
        val validCharCount = text.count { it in validChars }
        val validRatio = validCharCount.toFloat() / text.length
        
        // More lenient threshold for ML Kit (70% instead of 80%)
        // Also check for MRZ-like patterns
        return validRatio > 0.7 || 
               (validRatio > 0.6 && (text.contains("<<") || text.startsWith("P") || 
                text.startsWith("I") || text.startsWith("C") || 
                text.startsWith("A") || text.startsWith("X")))
    }
    
    /**
     * Close and clean up resources
     */
    fun close() {
        if (!isInitialized && textRecognizer == null) {
            debug("ML Kit already closed or never initialized")
            return
        }
        
        try {
            // Cancel all ongoing coroutines
            ocrScope.cancel()
            
            // ML Kit text recognizer doesn't need explicit cleanup
            textRecognizer = null
            isInitialized = false
            
            debug("ML Kit text recognizer closed and state reset")
        } catch (e: Exception) {
            Log.w(TAG, "Error closing ML Kit text recognizer: ${e.message}")
        }
    }
}
