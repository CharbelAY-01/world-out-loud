package org.worldoutloud.world_out_loud

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.location.LocationManager
import android.provider.Settings
import com.google.android.gms.common.api.ResolvableApiException
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.LocationSettingsRequest
import com.google.android.gms.location.Priority
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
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
    private var pendingPermissions: MethodChannel.Result? = null
    private val permissionCode = 4242
    private val wanted = arrayOf(
        Manifest.permission.CAMERA,
        Manifest.permission.RECORD_AUDIO,
        Manifest.permission.ACCESS_FINE_LOCATION,
        Manifest.permission.ACCESS_COARSE_LOCATION,
    )

    private fun granted(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    private fun permissionReport() = mapOf(
        "camera" to granted(Manifest.permission.CAMERA),
        "microphone" to granted(Manifest.permission.RECORD_AUDIO),
        "location" to (granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)),
    )

    private var pendingLocation: MethodChannel.Result? = null
    private val locationCode = 4343

    private fun locationOn(): Boolean {
        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) lm.isLocationEnabled
        else lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    }

    /**
     * The phone's own Location switch is off: show Android's "Turn on location?" dialog (one button, read by
     * TalkBack) instead of failing silently. Falls back to the Location settings screen without Play services.
     */
    private fun requestLocationService(result: MethodChannel.Result) {
        if (locationOn()) {
            result.success(true)
            return
        }
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 5000).build()
        val settings = LocationSettingsRequest.Builder().addLocationRequest(request).setAlwaysShow(true).build()
        LocationServices.getSettingsClient(this).checkLocationSettings(settings)
            .addOnSuccessListener { result.success(true) }
            .addOnFailureListener { e ->
                if (e is ResolvableApiException) {
                    try {
                        pendingLocation?.success(locationOn())
                        pendingLocation = result
                        e.startResolutionForResult(this, locationCode)
                        return@addOnFailureListener
                    } catch (_: IntentSender.SendIntentException) {
                        pendingLocation = null
                    }
                }
                try {
                    startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
                } catch (_: Exception) {
                }
                result.success(false)
            }
    }

    @Deprecated("Activity result for the location dialog")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != locationCode) return
        pendingLocation?.success(resultCode == Activity.RESULT_OK || locationOn())
        pendingLocation = null
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != permissionCode) return
        pendingPermissions?.success(permissionReport())
        pendingPermissions = null
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // camera + microphone + location asked in ONE go during the spoken setup (each dialog still needs a tap:
        // TalkBack double-tap, or someone nearby)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.worldoutloud/permissions").setMethodCallHandler { call, result ->
            if (call.method != "request") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val missing = wanted.filter { !granted(it) }
            if (missing.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                result.success(permissionReport())
                return@setMethodCallHandler
            }
            pendingPermissions?.success(permissionReport()) // an older request that never returned
            pendingPermissions = result
            requestPermissions(missing.toTypedArray(), permissionCode)
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.worldoutloud/location").setMethodCallHandler { call, result ->
            when (call.method) {
                "isOn" -> result.success(locationOn())
                "requestOn" -> requestLocationService(result)
                else -> result.notImplemented()
            }
        }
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
        // the echo-cancelling microphone puts Android in call mode, which plays sound through the EARPIECE:
        // ask for the loudspeaker (or a headset the user plugged in / paired) instead
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "org.worldoutloud/audio").setMethodCallHandler { call, result ->
            if (call.method != "speaker") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val devices = am.availableCommunicationDevices
                    val order = listOf(
                        AudioDeviceInfo.TYPE_WIRED_HEADSET to "headset",
                        AudioDeviceInfo.TYPE_WIRED_HEADPHONES to "headset",
                        AudioDeviceInfo.TYPE_USB_HEADSET to "headset",
                        AudioDeviceInfo.TYPE_BLE_HEADSET to "bluetooth",
                        AudioDeviceInfo.TYPE_BLUETOOTH_SCO to "bluetooth",
                        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER to "speaker",
                    )
                    var chosen: String? = null
                    for ((type, name) in order) {
                        val d = devices.firstOrNull { it.type == type } ?: continue
                        if (am.setCommunicationDevice(d)) {
                            chosen = name
                            break
                        }
                    }
                    result.success(chosen)
                } else {
                    @Suppress("DEPRECATION")
                    if (!am.isWiredHeadsetOn && !am.isBluetoothScoOn) am.isSpeakerphoneOn = true
                    result.success("speaker")
                }
            } catch (e: Exception) {
                result.success(null)
            }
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
