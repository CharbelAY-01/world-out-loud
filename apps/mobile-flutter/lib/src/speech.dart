import 'dart:async';

import 'package:flutter/foundation.dart';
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
    _tts.setStartHandler(() {
      _started = true;
      _setSpeaking(true);
    });
    // a late "cancelled" from the PREVIOUS sentence (stopped just before this one) must not end this one
    _tts.setCompletionHandler(() => _finished(onlyIfStarted: true));
    _tts.setCancelHandler(() => _finished(onlyIfStarted: true));
    _tts.setErrorHandler((_) => _finished());
  }

  final FlutterTts _tts = FlutterTts();
  bool _speaking = false;
  void Function(bool)? _listener;
  Completer<void>? _done;
  bool _started = false;

  /// Times the engine never said it finished (the app then stopped waiting by itself).
  int timeouts = 0;

  void _setSpeaking(bool v) {
    _speaking = v;
    _listener?.call(v);
  }

  void _finished({bool onlyIfStarted = false}) {
    if (onlyIfStarted && !_started) return;
    _started = false;
    _setSpeaking(false);
    final d = _done;
    _done = null;
    if (d != null && !d.isCompleted) d.complete();
  }

  /// Longest time [text] can take to say: the microphone is ignored while the app talks, so a speech engine
  /// that never reports "finished" (stopped by Android, app in the background) must not leave it deaf.
  static Duration maxSpeakingTime(String text, double rate) {
    final perChar = (90 / (rate <= 0 ? 0.5 : rate) * 0.5).round(); // ~90 ms per character at the normal rate
    return Duration(milliseconds: (3000 + text.length * perChar).clamp(3000, 45000));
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
    await stop(); // the previous sentence ends here (its caller stops waiting too)
    await routeToLoudspeaker(); // never the earpiece (the microphone's call mode would pick it)
    await _tts.setLanguage(lang.ttsLocale);
    await _tts.setSpeechRate(rate);
    final done = _done = Completer<void>();
    _started = false;
    // finished = the engine's completion / cancel / error callback, or the time limit (never wait forever)
    unawaited(
      _tts.speak(text).then((r) {
        if (r != 1) _finished(); // refused or discarded: nothing will be said
      }, onError: (_) => _finished()),
    );
    await done.future.timeout(
      maxSpeakingTime(text, rate),
      onTimeout: () {
        timeouts++;
        debugPrint('WOL tts: no "finished" from the speech engine after ${text.length} chars; continuing');
        _setSpeaking(false);
        if (identical(_done, done)) _done = null;
      },
    );
  }

  @override
  Future<void> stop() async {
    await _tts.stop();
    _finished();
  }
}
