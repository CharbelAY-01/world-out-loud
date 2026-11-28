import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import 'src/app_state.dart';
import 'src/l10n.dart';
import 'src/net/api.dart';
import 'src/net/discovery.dart';
import 'src/rtc/rtc_controller.dart';
import 'src/rtc/webrtc_media.dart';
import 'src/sensing.dart';
import 'src/speech.dart';
import 'src/voice.dart';
import 'src/ui/screens.dart';
import 'src/ui/theme.dart';

/// Preferences in SharedPreferences; the device token in the OS keystore (Android Keystore / iOS Keychain).
class DeviceStore implements Store {
  DeviceStore(this._prefs);
  final SharedPreferences _prefs;
  static const _secure = FlutterSecureStorage();

  @override
  Future<String?> read(String key) async => key == 'token' ? _secure.read(key: key) : _prefs.getString(key);

  @override
  Future<void> write(String key, String? value) async {
    if (key == 'token') {
      value == null ? await _secure.delete(key: key) : await _secure.write(key: key, value: value);
    } else {
      value == null ? await _prefs.remove(key) : await _prefs.setString(key, value);
    }
  }
}

/// The laptop's local development CA (PUBLIC certificate only), copied in by scripts/windows/build-android.ps1.
Future<List<int>?> loadBundledCa() async {
  try {
    final d = await rootBundle.load('assets/certs/laptop-ca.pem');
    return d.buffer.asUint8List();
  } catch (_) {
    return null; // not bundled: only certificates trusted by the phone's system store work
  }
}

const _vibrate = MethodChannel('org.worldoutloud/vibrate');
const _permissions = MethodChannel('org.worldoutloud/permissions');

/// Camera + microphone + location in ONE request (Android shows its dialogs one after the other; each needs a
/// tap). Returns whether the microphone is allowed.
Future<bool> requestAllPermissions() async {
  try {
    final r = await _permissions.invokeMapMethod<String, bool>('request');
    return r?['microphone'] ?? false;
  } catch (_) {
    return RecordMicStream().hasPermission(); // no native channel: the recorder asks for the microphone itself
  }
}

/// Feedback that can be felt. Never the only signal: every haptic goes with speech or a screen-reader message.
Future<void> deviceHaptic(Haptic kind) async {
  try {
    switch (kind) {
      case Haptic.warning: // obstacle cue: three strong pulses (real vibrator, not a UI tick)
        final ok = await _vibrate.invokeMethod<bool>('pattern', {
          'timings': [0, 180, 90, 180, 90, 260],
        });
        if (ok != true) await HapticFeedback.heavyImpact();
      case Haptic.heard: // "I heard you" - a short pulse
        final ok = await _vibrate.invokeMethod<bool>('pattern', {
          'timings': [0, 40],
        });
        if (ok != true) await HapticFeedback.lightImpact();
      case Haptic.tap:
        await HapticFeedback.selectionClick();
    }
  } catch (_) {
    // no vibrator / not Android: speech and screen-reader messages still carry the information
  }
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final prefs = await SharedPreferences.getInstance();
  final ctx = buildSecurityContext(await loadBundledCa());
  final media = WebRtcMediaEngine();
  final state = AppState(
    store: DeviceStore(prefs),
    apiFactory: (url, token) => Api.secure(baseUrl: url, ctx: ctx, token: token),
    rtcFactory: (api, token, sid) => RtcController(
      signalUri: api.signalingUri(),
      token: token,
      sessionId: sid,
      media: media,
      channelFactory: (uri) => IoSignalChannel.connect(uri, buildHttpClient(ctx)),
    ),
    speaker: TtsSpeaker(),
    sensors: DeviceSensors(),
    mic: RecordMicStream(),
    haptic: deviceHaptic,
    requestPermissions: requestAllPermissions,
    initialLang: WidgetsBinding.instance.platformDispatcher.locale.languageCode == 'fr' ? Lang.fr : Lang.en,
    discovery: ServerDiscovery(probe: httpsHealthProbe(ctx), localIpv4s: localIpv4Addresses),
    keepAwake: (on) async {
      try {
        on ? await WakelockPlus.enable() : await WakelockPlus.disable();
      } catch (_) {}
    },
  );
  unawaited(state.load());
  runApp(
    WorldOutLoudApp(
      state: state,
      preview: (context, s) => CameraPreview(media: media),
    ),
  );
}

class WorldOutLoudApp extends StatelessWidget {
  const WorldOutLoudApp({super.key, required this.state, this.preview});
  final AppState state;
  final PreviewBuilder? preview;

  @override
  Widget build(BuildContext context) => AppScope(
    state: state,
    child: ListenableBuilder(
      listenable: state,
      builder: (context, _) => MaterialApp(
        title: 'World Out Loud',
        debugShowCheckedModeBanner: false,
        theme: buildTheme(Brightness.light),
        darkTheme: buildTheme(Brightness.dark),
        highContrastTheme: buildTheme(Brightness.light, highContrast: true),
        highContrastDarkTheme: buildTheme(Brightness.dark, highContrast: true),
        locale: Locale(state.lang.name),
        supportedLocales: const [Locale('en'), Locale('fr')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: Announcer(child: AppRoot(preview: preview)),
      ),
    ),
  );
}

/// Small local preview of what the back camera sends (decorative for screen-reader users).
class CameraPreview extends StatefulWidget {
  const CameraPreview({super.key, required this.media});
  final WebRtcMediaEngine media;
  @override
  State<CameraPreview> createState() => _CameraPreviewState();
}

class _CameraPreviewState extends State<CameraPreview> {
  final _renderer = RTCVideoRenderer();
  bool _ready = false;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _renderer.initialize().then((_) {
      if (!mounted) return;
      setState(() => _ready = true);
      _poll = Timer.periodic(const Duration(milliseconds: 500), (_) {
        final s = widget.media.cameraStream;
        if (_renderer.srcObject != s) setState(() => _renderer.srcObject = s);
      });
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    _renderer.srcObject = null;
    _renderer.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ClipRRect(
    borderRadius: BorderRadius.circular(16),
    child: ColoredBox(
      color: Colors.black,
      child: _ready ? RTCVideoView(_renderer, objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover) : null,
    ),
  );
}
