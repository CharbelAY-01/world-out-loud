import 'dart:async';

import 'package:flutter_tts/flutter_tts.dart';

import 'audio_route.dart';
import 'l10n.dart';

/// Text-to-speech with the phone's own engine (Android: Google TTS / Samsung TTS; iOS: AVSpeechSynthesizer).
/// Voices differ per device; when no voice exists for the language the UI shows the text instead.
abstract class Speaker {
  bool get speaking;
  Future<bool> hasVoice(Lang lang);
  Future<void> speak(String text, Lang lang, {double rate = 0.5});
  Future<void> stop();
  set onSpeakingChanged(void Function(bool speaking)? f);
}

class TtsSpeaker implements Speaker {
  TtsSpeaker() {
    _tts.setStartHandler(() => _setSpeaking(true));
    _tts.setCompletionHandler(() => _setSpeaking(false));
    _tts.setCancelHandler(() => _setSpeaking(false));
    _tts.setErrorHandler((_) => _setSpeaking(false));
    unawaited(_tts.awaitSpeakCompletion(true));
  }

  final FlutterTts _tts = FlutterTts();
  bool _speaking = false;
  void Function(bool)? _listener;

  void _setSpeaking(bool v) {
    _speaking = v;
    _listener?.call(v);
  }

  @override
  bool get speaking => _speaking;

  @override
  set onSpeakingChanged(void Function(bool speaking)? f) => _listener = f;

  @override
  Future<bool> hasVoice(Lang lang) async {
    try {
      final r = await _tts.isLanguageAvailable(lang.ttsLocale);
      return r == true || r == 1;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<void> speak(String text, Lang lang, {double rate = 0.5}) async {
    if (text.trim().isEmpty) return;
    await _tts.stop();
    await routeToLoudspeaker(); // never the earpiece (the microphone's call mode would pick it)
    await _tts.setLanguage(lang.ttsLocale);
    await _tts.setSpeechRate(rate);
    await _tts.speak(text);
  }

  @override
  Future<void> stop() async {
    await _tts.stop();
    _setSpeaking(false);
  }
}
