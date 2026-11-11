package org.worldoutloud.world_out_loud

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * One small native channel: a real vibration pattern for the obstacle cue. Flutter's HapticFeedback only
 * produces short UI "ticks" that many phones (Samsung "touch feedback") switch off; the cue must be felt.
 */
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // which optional sensors this phone has (features that need a missing one simply stay off)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.worldoutloud/capabilities").setMethodCallHandler { call, result ->
            if (call.method != "probe") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val sm = getSystemService(Context.SENSOR_SERVICE) as? SensorManager
            fun has(type: Int) = sm?.getDefaultSensor(type) != null
            var tof = false
            try {
                val cm = getSystemService(Context.CAMERA_SERVICE) as CameraManager
                for (id in cm.cameraIdList) {
                    val caps = cm.getCameraCharacteristics(id).get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES)
                    if (caps != null && caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_DEPTH_OUTPUT)) tof = true
                }
            } catch (e: Exception) {
                // no camera access: report no depth camera
            }
            result.success(
                mapOf(
                    "magnetometer" to has(Sensor.TYPE_MAGNETIC_FIELD),
                    "barometer" to has(Sensor.TYPE_PRESSURE),
                    "gyroscope" to has(Sensor.TYPE_GYROSCOPE),
                    "tof" to tof,
                )
            )
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.worldoutloud/vibrate").setMethodCallHandler { call, result ->
            if (call.method != "pattern") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val timings = (call.argument<List<Int>>("timings") ?: listOf(0, 200)).map { it.toLong() }.toLongArray()
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            if (vibrator == null || !vibrator.hasVibrator()) {
                result.success(false)
                return@setMethodCallHandler
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(timings, -1))
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(timings, -1)
            }
            result.success(true)
        }
    }
}
