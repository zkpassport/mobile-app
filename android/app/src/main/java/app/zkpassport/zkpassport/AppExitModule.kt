package app.zkpassport.zkpassport

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

// Names for ApplicationExitInfo.reason, so a report reads "LOW_MEMORY" instead of 3
private val EXIT_REASONS = mapOf(
    ApplicationExitInfo.REASON_ANR to "ANR",
    ApplicationExitInfo.REASON_CRASH to "CRASH",
    ApplicationExitInfo.REASON_CRASH_NATIVE to "CRASH_NATIVE",
    ApplicationExitInfo.REASON_DEPENDENCY_DIED to "DEPENDENCY_DIED",
    ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE to "EXCESSIVE_RESOURCE_USAGE",
    ApplicationExitInfo.REASON_EXIT_SELF to "EXIT_SELF",
    ApplicationExitInfo.REASON_FREEZER to "FREEZER",
    ApplicationExitInfo.REASON_INITIALIZATION_FAILURE to "INITIALIZATION_FAILURE",
    ApplicationExitInfo.REASON_LOW_MEMORY to "LOW_MEMORY",
    ApplicationExitInfo.REASON_OTHER to "OTHER",
    ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE to "PACKAGE_STATE_CHANGE",
    ApplicationExitInfo.REASON_PACKAGE_UPDATED to "PACKAGE_UPDATED",
    ApplicationExitInfo.REASON_PERMISSION_CHANGE to "PERMISSION_CHANGE",
    ApplicationExitInfo.REASON_SIGNALED to "SIGNALED",
    ApplicationExitInfo.REASON_UNKNOWN to "UNKNOWN",
    ApplicationExitInfo.REASON_USER_REQUESTED to "USER_REQUESTED",
    ApplicationExitInfo.REASON_USER_STOPPED to "USER_STOPPED",
)

class AppExitModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "AppExitModule"

    /** How the first app process that ended after `since` (ms) ended; null before Android 11 */
    @ReactMethod fun getFirstExitAfter(since: Double, promise: Promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            promise.resolve(null)
            return
        }
        try {
            val activityManager =
                reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            // Newest first, so the last match is the first exit after `since`
            val exit = activityManager
                .getHistoricalProcessExitReasons(null, 0, 0)
                .lastOrNull { it.timestamp >= since.toLong() }
            if (exit == null) {
                promise.resolve(null)
                return
            }
            val result = Arguments.createMap()
            result.putString("reason", EXIT_REASONS[exit.reason] ?: exit.reason.toString())
            result.putString("description", exit.description)
            result.putBoolean(
                "foreground",
                exit.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND,
            )
            result.putDouble("timestamp", exit.timestamp.toDouble())
            promise.resolve(result)
        } catch (e: Throwable) {
            promise.reject("APP_EXIT_ERROR", "Unable to read the app exit: $e", e)
        }
    }
}
