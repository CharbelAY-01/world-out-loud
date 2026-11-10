import 'dart:async';
import 'dart:io';

import 'package:flutter_tts/flutter_tts.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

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

/// Records one spoken question (AAC-LC in an M4A container, 16 kHz mono), sent to the laptop's Whisper.
/// Nothing is recorded unless the user tapped "Ask AI"; the file is deleted after upload.
abstract class QuestionRecorder {
  Future<bool> hasPermission();
  Future<void> start();
  Future<File?> stop();
  Future<void> cancel();
}

class AacQuestionRecorder implements QuestionRecorder {
  final AudioRecorder _rec = AudioRecorder();
  String? _path;

  @override
  Future<bool> hasPermission() => _rec.hasPermission();

  @override
  Future<void> start() async {
    final dir = await getTemporaryDirectory();
    _path = '${dir.path}${Platform.pathSeparator}question_${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _rec.start(
      const RecordConfig(encoder: AudioEncoder.aacLc, sampleRate: 16000, numChannels: 1, bitRate: 64000),
      path: _path!,
    );
  }

  @override
  Future<File?> stop() async {
    final p = await _rec.stop();
    final path = p ?? _path;
    _path = null;
    if (path == null) return null;
    final f = File(path);
    return await f.exists() ? f : null;
  }

  @override
  Future<void> cancel() async {
    await _rec.cancel();
    _path = null;
  }
}
