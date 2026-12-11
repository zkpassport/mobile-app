package app.zkpassport.zkpassport

import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.Map
import java.util.HashMap
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.Arguments
import androidx.annotation.NonNull
import android.net.Uri
import com.facebook.react.bridge.Promise
import java.io.IOException
import android.content.Context
import java.io.ByteArrayOutputStream
import java.io.File

import android.util.Log
import com.google.gson.Gson
import com.noirandroid.lib.Circuit
import com.noirandroid.lib.Noir
import android.os.Environment
import android.os.StatFs
import kotlin.math.max

class NoirModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "NoirModule"
    var circuits: HashMap<String, Circuit> = HashMap()

    companion object {
        var globalSrsNumPoints: Int = 0
        val srsLock = Any()
    }

    init {
        // Older versions copied the bundled SRS here. Free the space on upgraded installs.
        File(reactContext.filesDir, "local_srs_21").delete()
    }

    fun setupGlobalSrsIfNeeded(srsPath: String, circuitSize: Int): Int {
        synchronized(srsLock) {
            if (globalSrsNumPoints == 0) {
                globalSrsNumPoints = Noir.setup_srs(circuitSize, srsPath)
            }
            return globalSrsNumPoints
        }
    }

    fun getFreeDiskSpace(): Long {
        val stat = StatFs(Environment.getDataDirectory().path)
        return stat.availableBytes
    }

    fun loadCircuit(circuitData: String, size: Int, lowMemoryMode: Boolean, promise: Promise): String? {
        try {
            // Get free disk space and subtract 1GB to leave some margin space
            val freeDiskSpace = if (lowMemoryMode) max(0, getFreeDiskSpace() - 1024 * 1024 * 1024) else 0
            val circuit = Circuit.fromJsonManifest(circuitData, size, lowMemoryMode && freeDiskSpace > 0, freeDiskSpace)
            val id = circuit.manifest.hash.toLong().toString()
            circuits.put(id, circuit)
            return id
        } catch (e: Exception){
            Log.d("CIRCUIT_LOAD_FAIL", e.toString());
            promise.reject("CIRCUIT_LOAD_FAIL", "Unable to load circuit. Please check the circuit was compiled with the correct version of Noir")
        }
        return null
    }

    @ReactMethod fun setupCircuit(circuitData: String, size: Int, lowMemoryMode: Boolean, srsPath: String, srsCircuitSize: Int, promise: Promise) {
        Thread {
            // An error escaping this thread would kill the app instead of reaching JS
            try {
                val circuitId = loadCircuit(circuitData, size, lowMemoryMode, promise) ?: return@Thread

                val circuit = circuits.get(circuitId)

                circuit?.num_points = setupGlobalSrsIfNeeded(srsPath, srsCircuitSize)

                var result: WritableMap = Arguments.createMap()
                result.putString("circuitId", circuitId)
                promise.resolve(result)
            } catch (e: Throwable) {
                Log.d("CIRCUIT_SETUP_ERROR", e.toString())
                promise.reject("CIRCUIT_SETUP_ERROR", "Unable to set up the circuit: $e", e)
            }
        }.start()
    }

    @ReactMethod fun prove(inputs: ReadableMap, circuitId: String, vk: String, promise: Promise) {
        Thread {
            val circuit = circuits.get(circuitId)
            if (circuit == null) {
                promise.reject("CIRCUIT_NOT_LOADED", "Circuit not loaded. Please load the circuit before generating a proof")
                return@Thread
            }

            try {
                // Convert to non-nullable map
                val inputMap = inputs.toHashMap().mapValues { it.value ?: "" }
                var proof: String? = circuit.prove(inputMap, vk)

                var result: WritableMap = Arguments.createMap()
                result.putString("proof", proof)
                promise.resolve(result)
            } catch (e: Throwable) {
                // Throwable as in setupCircuit: an error escaping this thread would kill the app
                Log.d("PROOF_GENERATION_ERROR", e.toString())
                // Only the start of the text: after a colon or quote the prover can show an input value, which is ID data
                val reason = e.message.orEmpty().substringBefore(":").substringBefore("'").trim()
                promise.reject("PROOF_GENERATION_ERROR", "Unable to generate the proof: ${e.javaClass.simpleName}: $reason", e)
            }
        }.start()
    }

    @ReactMethod fun verify(proof: String, circuitId: String, vk: String, promise: Promise) {
        Thread {
            val circuit = circuits.get(circuitId)
            if (circuit == null) {
                promise.reject("CIRCUIT_NOT_LOADED", "Circuit not loaded. Please load the circuit before verifying a proof")
                return@Thread
            }

            try {
                var verified: Boolean? = circuit.verify(proof, vk)

                var result: WritableMap = Arguments.createMap()
                result.putBoolean("verified", verified!!)
                promise.resolve(result)
            } catch (e: Exception) {
                Log.d("PROOF_VERIFICATION_ERROR", e.toString())
                promise.reject("PROOF_VERIFICATION_ERROR", "Unable to verify the proof. Check the proof is formatted correctly")
            }
        }.start()
    }

    @ReactMethod fun execute(inputs: ReadableMap, circuitId: String, promise: Promise) {
        Thread {
            val circuit = circuits.get(circuitId)
            if (circuit == null) {
                promise.reject("CIRCUIT_NOT_LOADED", "Circuit not loaded. Please load the circuit before executing")
                return@Thread
            }

            // Convert to non-nullable map
            val inputMap = inputs.toHashMap().mapValues { it.value ?: "" }
            var witness: Array<String>? = circuit.execute(inputMap)  
            var witnessArray: WritableArray = Arguments.createArray()
            witness?.forEach { witnessArray.pushString(it) }

            var result: WritableMap = Arguments.createMap()
            result.putArray("witness", witnessArray)
            promise.resolve(result)
        }.start()
    }

    @ReactMethod fun clearCircuit(circuitId: String, promise: Promise) {
        circuits.remove(circuitId)
        var result: WritableMap = Arguments.createMap()
        result.putBoolean("success", true)
        promise.resolve(result)
    }

    @ReactMethod fun clearAllCircuits(promise: Promise) {
        circuits.clear()
        var result: WritableMap = Arguments.createMap()
        result.putBoolean("success", true)
        promise.resolve(result)
    }
}