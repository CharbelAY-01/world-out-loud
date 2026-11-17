import 'package:flutter/services.dart';

const _audio = MethodChannel('org.worldoutloud/audio');

/// Sends the app's sound (spoken answers, the helper's voice) to the loudspeaker - or to a connected headset.
///
/// The echo-cancelling microphone puts Android in "call mode", and in call mode Android plays sound through the
/// earpiece (held to the ear), which a person holding the phone out in front of them cannot hear. Returns the
/// output chosen ("speaker", "headset", "bluetooth", ...) or null when it could not be set (tests, old devices).
Future<String?> routeToLoudspeaker() async {
  try {
    return await _audio.invokeMethod<String>('speaker');
  } catch (_) {
    return null; // no native side (tests) or not supported: the default route stays
  }
}
