import 'dart:async';

import 'package:flutter/foundation.dart';

import 'l10n.dart';
import 'net/api.dart';
import 'rtc/rtc_controller.dart';
import 'sensing.dart';
import 'speech.dart';
import 'voice.dart';

/// Persistent key/value storage (preferences + the device token, which goes to secure storage).
abstract class Store {
  Future<String?> read(String key);
  Future<void> write(String key, String? value);
}

/// Hands-free voice mode, as shown and announced to the user.
enum VoicePhase {
  off, // assistance not running
  listening, // microphone on, waiting for speech
  hearing, // speech detected right now
  thinking, // transcribing + answering
  speaking, // the app is talking (the microphone input is ignored meanwhile: no self-echo)
  paused, // the user paused listening
  inCall, // the microphone belongs to the helper call
  micDenied,
}

enum Haptic { heard, warning, tap }

class Announcement {
  Announcement(this.text, {this.critical = false});
  final String text;
  final bool critical;
}

typedef ApiFactory = Api Function(String baseUrl, String? token);
typedef RtcFactory = RtcController Function(Api api, String token, String sessionId);

/// App-wide state for the phone (ChangeNotifier; UI in lib/src/ui). All network, media, microphone, speech and
/// vibration parts are injected so widget tests run without a phone or a server.
class AppState extends ChangeNotifier {
  AppState({
    required this.store,
    required this.apiFactory,
    required this.rtcFactory,
    required this.speaker,
    required this.mic,
    this.sensors,
    this.keepAwake,
    this.haptic,
    this.vadConfig = const VadConfig(),
    this.echoTail = const Duration(milliseconds: 600),
    this.thinkingCueAfter = const Duration(seconds: 4),
    this.obstacleRepeatGap = const Duration(milliseconds: 2500),
    this.guideInterval = const Duration(seconds: 4),
    this.guideDuration = const Duration(seconds: 60),
    this.callPromptEvery = const Duration(seconds: 6),
    this.endTapGuard = const Duration(seconds: 2),
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final Store store;
  final ApiFactory apiFactory;
  final RtcFactory rtcFactory;
  final Speaker speaker;
  final MicStream mic;

  /// Optional phone sensors (GPS, compass, motion, barometer); null in tests that do not need them.
  final Sensors? sensors;
  final Future<void> Function(bool on)? keepAwake;
  final Future<void> Function(Haptic kind)? haptic;
  final VadConfig vadConfig;
  final Duration echoTail, thinkingCueAfter, obstacleRepeatGap, guideInterval, guideDuration;

  /// While the phone rings, an unclear reply re-prompts "say accept or decline" at most this often.
  final Duration callPromptEvery;
  final Duration endTapGuard;
  final DateTime Function() _clock;

  // ------------------------------------------------------------------------ persisted
  Lang lang = Lang.en;
  bool langChosen = false;
  bool consented = false;
  bool obstacleChosen = false;
  bool obstacleCues = false; // opt-in, OFF until the user turns it on
  bool locationSharing = false; // opt-in: GPS shared with the helper (emergency follow-up)
  String server = defaultServer;
  String? token;
  String? sessionId;
  String? lastSessionId;
  bool speakAnswers = true;
  bool speakStatus = true;
  double speechRate = 0.5;

  // ------------------------------------------------------------------------ runtime
  bool loaded = false;
  bool starting = false;
  RtcController? rtc;
  VoicePhase voice = VoicePhase.off;
  String? lastHeard;
  String? lastQuestion;
  Answer? lastAnswer;
  bool answerVoiceMissing = false;
  String? lastAnnouncement;
  String? lastObstacle;
  int ignoredNoise = 0;
  final _announce = StreamController<Announcement>.broadcast();
  Stream<Announcement> get announcements => _announce.stream;
  StreamSubscription<RtcEvent>? _rtcSub;

  late Vad _vad = Vad(vadConfig);
  StreamSubscription<Uint8List>? _micSub;
  bool _micStarting = false;
  bool _busy = false; // one utterance at a time
  int _utteranceSeq = 0; // a tap on "cancel" invalidates the utterance in flight
  bool _userPaused = false;
  bool _speaking = false;
  DateTime _deafUntil = DateTime.fromMillisecondsSinceEpoch(0);
  bool _commandCheck = false;

  /// Sentences heard that were not meant for the assistant (a conversation nearby), ignored silently.
  int ignoredNotForMe = 0; // one "is this a command?" check at a time while an answer is in progress
  DateTime _lastCallPrompt = DateTime.fromMillisecondsSinceEpoch(0);
  DateTime _callActiveAt = DateTime.fromMillisecondsSinceEpoch(0);
  DateTime _lastObstacleAt = DateTime.fromMillisecondsSinceEpoch(0);
  final List<(DateTime, String)> _recentlySaid = [];
  Timer? _thinkingCue;
  Timer? _obstacleClear;

  // keep-checking mode: after a walking answer the app re-checks the way and speaks only when it changes
  bool guiding = false;
  Timer? _guideTimer;
  DateTime _guideUntil = DateTime.fromMillisecondsSinceEpoch(0);
  String? _guideState;
  String _guideQuestion = '';
  bool _guideInFlight = false;
  int guideChecks = 0;

  /// On-screen labels the screen reader may read aloud near the microphone (echo filter).
  final Set<String> uiLabels = {};

  String t(String key, [Map<String, Object?> args = const {}]) => tr(lang, key, args);

  bool get paired => token != null && token!.isNotEmpty;
  bool get assistanceOn => rtc != null && rtc!.state != RtcState.stopped && rtc!.state != RtcState.failed;
  bool get inCall => rtc != null && rtc!.call.phase == CallPhase.active;

  /// The helper is calling and the user has not answered yet.
  bool get callRinging => rtc != null && rtc!.call.phase == CallPhase.ringing && rtc!.call.initiator == 'operator';
  bool get micOn => _micSub != null;
  Api get api => apiFactory(server, token);

  Future<void> load() async {
    lang = langFromCode(await store.read('lang'));
    langChosen = await store.read('langChosen') == '1';
    consented = await store.read('consented2') == '1'; // consent text changed (hands-free mic): ask again
    obstacleChosen = await store.read('obstacleChosen') == '1';
    obstacleCues = await store.read('obstacleCues') == '1';
    locationSharing = await store.read('locationSharing') == '1';
    server = (await store.read('server')) ?? defaultServer;
    token = await store.read('token');
    lastSessionId = await store.read('lastSessionId');
    speakAnswers = (await store.read('speakAnswers')) != '0';
    speakStatus = (await store.read('speakStatus')) != '0';
    speechRate = double.tryParse(await store.read('speechRate') ?? '') ?? 0.5;
    loaded = true;
    notifyListeners();
  }

  // ------------------------------------------------------------------------ speaking & announcements

  /// Status message: always announced to the screen reader; also spoken by the app if "Spoken status" is on.
  void announce(String text, {bool critical = false, bool speak = true}) {
    lastAnnouncement = text;
    _remember(text);
    _announce.add(Announcement(text, critical: critical));
    if (speak && speakStatus) unawaited(_say(text));
    notifyListeners();
  }

  void _remember(String text) {
    final now = _clock();
    _recentlySaid
      ..add((now, text))
      ..removeWhere((e) => now.difference(e.$1) > const Duration(seconds: 25));
  }

  /// Speaks through the loudspeaker. While it talks (and for [echoTail] after) the microphone input is ignored,
  /// so the assistant never answers its own voice.
  Future<void> _say(String text) async {
    _remember(text);
    _speaking = true;
    if (voice == VoicePhase.listening || voice == VoicePhase.hearing) _setVoice(VoicePhase.speaking);
    rtc?.duckHelper(true);
    try {
      await speaker.speak(text, lang, rate: speechRate);
    } finally {
      rtc?.duckHelper(false);
      _speaking = false;
      _deafUntil = _clock().add(echoTail);
      _vad.reset();
      if (voice == VoicePhase.speaking) _setVoice(_restingPhase());
    }
  }

  Future<void> hearInstructions(String text) async {
    if (speaker.speaking) return speaker.stop();
    _remember(text);
    await speaker.speak(text, lang, rate: speechRate);
  }

  /// What the screen should say when nothing is happening right now.
  VoicePhase _restingPhase() {
    if (!assistanceOn) return VoicePhase.off;
    if (inCall) return VoicePhase.inCall;
    if (micOn) return VoicePhase.listening;
    if (voice == VoicePhase.micDenied) return VoicePhase.micDenied;
    return _userPaused ? VoicePhase.paused : VoicePhase.off;
  }

  void _setVoice(VoicePhase v) {
    if (voice == v) return;
    voice = v;
    notifyListeners();
  }

  // ------------------------------------------------------------------------ onboarding

  Future<void> chooseLanguage(Lang l) async {
    lang = l;
    langChosen = true;
    await store.write('lang', l.code);
    await store.write('langChosen', '1');
    notifyListeners();
  }

  Future<void> acceptConsent() async {
    consented = true;
    await store.write('consented2', '1');
    notifyListeners();
  }

  Future<void> chooseObstacleCues(bool on) async {
    obstacleChosen = true;
    await store.write('obstacleChosen', '1');
    await setObstacleCues(on);
  }

  /// Returns null on success, else a user-facing error message.
  Future<String?> pair(String serverUrl, String code, String name) async {
    final c = code.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(c)) return t('pair.err.format');
    final url = serverUrl.trim().replaceAll(RegExp(r'/+$'), '');
    final uri = Uri.tryParse(url);
    if (uri == null || !(uri.scheme == 'https' || uri.scheme == 'http') || uri.host.isEmpty) {
      return t('pair.err.network');
    }
    try {
      final tok = await apiFactory(url, null).pair(c, name.trim().isEmpty ? t('pair.nameDefault') : name.trim());
      server = url;
      token = tok;
      await store.write('server', url);
      await store.write('token', tok);
      announce(t('pair.success'));
      notifyListeners();
      return null;
    } on ApiException catch (e) {
      return switch (e.kind) {
        ApiErrorKind.tls => t('pair.err.tls'),
        ApiErrorKind.network => t('pair.err.network'),
        ApiErrorKind.rateLimited => t('pair.err.rate'),
        _ => t('pair.err.invalid'),
      };
    }
  }

  // ------------------------------------------------------------------------ assistance

  Future<void> startAssistance() async {
    if (starting || assistanceOn || !paired) return;
    starting = true;
    notifyListeners();
    try {
      final a = api;
      final sid = sessionId ?? (await a.createSession(lang.code)).id;
      sessionId = sid;
      lastSessionId = sid;
      await store.write('lastSessionId', sid);
      final c = rtcFactory(a, token!, sid);
      rtc = c;
      c.addListener(notifyListeners);
      c.beforeCallMic = _stopListening;
      c.obstacleLang = lang.code;
      c.setObstacleCues(obstacleCues);
      _rtcSub = c.events.listen(_onRtcEvent);
      _userPaused = false;
      await keepAwake?.call(true);
      await _startSensors();
      await c.start();
    } on ApiException catch (e) {
      announce(switch (e.kind) {
        ApiErrorKind.auth => t('err.auth'),
        ApiErrorKind.network || ApiErrorKind.tls => t('net.serverDown'),
        _ => t('voice.error'),
      }, critical: true);
      if (e.kind == ApiErrorKind.auth) await _forgetToken();
    } finally {
      starting = false;
      notifyListeners();
    }
  }

  /// "Stop assistance": camera and microphone off, call ended, session ended on the server.
  Future<void> stopAssistance() async {
    final c = rtc;
    final sid = sessionId;
    _utteranceSeq++;
    _stopGuiding();
    await _senseSub?.cancel();
    _senseSub = null;
    await sensors?.stop();
    await _stopListening();
    await speaker.stop();
    await _teardownRtc(c);
    sessionId = null;
    _setVoice(VoicePhase.off);
    await keepAwake?.call(false);
    if (sid != null) {
      try {
        await api.endSession(sid);
      } on ApiException {
        // offline: the server ends the session itself when the phone disconnects
      }
    }
    announce(t('live.stopped'));
  }

  Future<void> _teardownRtc(RtcController? c) async {
    await _rtcSub?.cancel();
    _rtcSub = null;
    if (c != null) {
      c.removeListener(notifyListeners);
      c.beforeCallMic = null;
      await c.stop();
    }
    rtc = null;
    notifyListeners();
  }

  void _onRtcEvent(RtcEvent e) {
    switch (e) {
      case Connected(:final first):
        // (re)connected: the laptop forgets per-connection state - tell it again what this phone has / where it is
        if (capabilities != null) rtc?.sendInfo({'type': 'capabilities', ...capabilities!.toJson()});
        final fix = sensors?.lastFix;
        if (locationSharing && fix != null) {
          rtc?.sendInfo({'type': 'location', ...fix.toJson(), 'heading': sensors?.heading});
        }
        if (first) {
          announce(t('voice.ready'), critical: true);
          unawaited(_startListening());
        } else {
          announce(t('live.announce.restored'), critical: true);
        }
      case Reconnecting(:final attempt, :final max):
        announce(
          t('live.announce.reconnectingAttempt', {'n': attempt, 'max': max}),
          critical: true,
          speak: attempt == 1,
        );
      case Failed(:final error):
        announce(switch (error) {
          RtcError.camera => t('err.camera'),
          RtcError.auth => t('err.auth'),
          RtcError.sessionEnded || RtcError.sessionMissing => t('err.sessionEnded'),
          RtcError.busy => t('err.busy'),
          _ => t('live.announce.failed'),
        }, critical: true);
        if (error == RtcError.sessionEnded || error == RtcError.sessionMissing) sessionId = null;
        if (error == RtcError.auth) unawaited(_forgetToken());
        unawaited(_stopListening().then((_) => _setVoice(VoicePhase.off)));
        unawaited(keepAwake?.call(false));
        unawaited(sensors?.stop()); // battery: no sensors while assistance is down
      case CallChanged(:final prev, :final next):
        if (next.phase != prev.phase) _callActiveAt = _clock(); // the call button just changed under the finger
        if (next.phase == CallPhase.ringing && next.initiator == 'operator' && prev.phase != CallPhase.ringing) {
          // stop the assistant first, THEN announce the call (so stopping cannot cut the announcement)
          unawaited(_interruptForCall().then((_) => _announceCall(prev, next)));
        } else {
          _announceCall(prev, next);
        }
        if (next.phase == CallPhase.active) {
          _setVoice(VoicePhase.inCall);
        } else if (next.phase == CallPhase.idle && prev.phase == CallPhase.active) {
          // the call microphone is released first, then hands-free listening comes back
          if (_userPaused) _setVoice(VoicePhase.paused);
          unawaited(Future<void>.delayed(const Duration(milliseconds: 400), _startListening));
        }
      case CallErrorEvent(:final code):
        announce(switch (code) {
          'no-helper' => t('call.noHelper'),
          'offline' => t('call.offline'),
          _ => t('call.notAllowed'),
        }, critical: true);
      case CallMicDenied():
        announce(t('call.micDenied'), critical: true);
      case ObstacleWarning(:final position, :final text, :final level):
        unawaited(_obstacle(position, serverText: text, level: level));
      case CallVoiceCommand(:final command):
        announce(
          t(switch (command) {
            'mute' => 'call.voiceMuted',
            'unmute' => 'call.voiceUnmuted',
            _ => 'call.voiceEnding',
          }),
          critical: true,
        );
    }
  }

  void _announceCall(CallInfo prev, CallInfo next) {
    final name = next.operatorName;
    if (next.phase == CallPhase.ringing && next.initiator == 'operator') {
      announce(t('call.incoming', {'name': _cap(name)}), critical: true);
    } else if (next.phase == CallPhase.ringing && next.initiator == 'phone') {
      announce(t('call.calling'));
    } else if (next.phase == CallPhase.active) {
      announce(t('call.connected'), critical: true);
    } else if (next.phase == CallPhase.idle) {
      announce(endReasonMessage(prev, next), critical: true);
    }
  }

  /// Plain-language reason for a call that ended (same mapping as apps/mobile-pwa `callEndKey`; server reasons:
  /// backend/app/services/webrtc/call.py).
  String endReasonMessage(CallInfo prev, CallInfo next) {
    final r = next.lastEndReason ?? '';
    final who = next.operatorName;
    if (prev.phase == CallPhase.ringing) {
      if (r == 'no_answer') {
        return prev.initiator == 'phone' ? t('call.end.noAnswerHelper') : t('call.end.missed', {'who': who});
      }
      if (r == 'declined') return prev.initiator == 'phone' ? t('call.end.helperDeclined') : t('call.end.youDeclined');
      if (r.startsWith('hangup') && prev.initiator == 'phone') return t('call.end.cancelled');
      if (r.startsWith('hangup') && prev.initiator == 'operator') {
        return t('call.end.helperCancelled', {'name': _cap(who)});
      }
    }
    if (r == 'phone_disconnected') return t('call.end.connectionLost');
    if (r == 'operator_disconnected') return t('call.end.helperLeft');
    return t('call.ended');
  }

  static String _cap(String s) => s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

  // ------------------------------------------------------------------------ obstacle cue

  /// "Careful: something may be close ahead." Interrupts the app's own speech (never the helper), vibrates,
  /// and is always spoken, even when spoken status messages are off. An attention cue, never a guarantee.
  Future<void> _followLanguage(Transcript tr, String text) async {
    final heard = tr.language;
    final sure = (tr.languageProbability ?? 0) >= 0.7 && text.split(' ').length >= 2;
    if (heard == null || !sure || heard == lang.code || (heard != 'en' && heard != 'fr')) return;
    await chooseLanguage(langFromCode(heard)); // answers, voice and obstacle warnings follow the user's language
    rtc?.obstacleLang = lang.code;
    if (obstacleCues) rtc?.setObstacleCues(true);
  }

  int _lastObstacleLevel = 0;

  Future<void> _obstacle(String position, {String? serverText, int level = 1}) async {
    final now = _clock();
    // repeat at most every obstacleRepeatGap - except when it gets worse ("careful" -> "stop")
    if (!obstacleCues) return;
    if (now.difference(_lastObstacleAt) < obstacleRepeatGap && level <= _lastObstacleLevel) return;
    _lastObstacleAt = now;
    _lastObstacleLevel = level;
    final text =
        serverText ??
        t(switch (position) {
          'left' => 'obstacle.left',
          'right' => 'obstacle.right',
          _ => 'obstacle.ahead',
        });
    lastObstacle = text;
    _obstacleClear?.cancel();
    _obstacleClear = Timer(const Duration(seconds: 4), () {
      lastObstacle = null;
      notifyListeners();
    });
    await haptic?.call(Haptic.warning);
    _remember(text);
    _announce.add(Announcement(text, critical: true));
    notifyListeners();
    await speaker.stop();
    await _say(text);
  }

  Future<void> setObstacleCues(bool on) async {
    obstacleCues = on;
    await store.write('obstacleCues', on ? '1' : '0');
    rtc?.setObstacleCues(on);
    notifyListeners();
  }

  // ------------------------------------------------------------------------ hands-free listening

  Future<void> _startListening() async {
    if (_micSub != null || _micStarting || _userPaused || !assistanceOn || inCall) return;
    _micStarting = true;
    try {
      if (!await mic.hasPermission()) {
        _setVoice(VoicePhase.micDenied);
        announce(t('voice.micDenied'), critical: true);
        return;
      }
      final stream = await mic.start();
      if (!assistanceOn || _userPaused || inCall) {
        await mic.stop();
        return;
      }
      _vad = Vad(vadConfig);
      _micSub = stream.listen(_onPcm, onError: (_) => unawaited(_micFailed()), onDone: () => _micSub = null);
      _setVoice(_speaking ? VoicePhase.speaking : (_busy ? VoicePhase.thinking : VoicePhase.listening));
    } catch (_) {
      _setVoice(VoicePhase.micDenied);
      announce(t('voice.micDenied'), critical: true);
    } finally {
      _micStarting = false;
    }
  }

  Future<void> _micFailed() async {
    await _stopListening();
    if (assistanceOn) {
      _setVoice(VoicePhase.micDenied);
      announce(t('voice.micLost'), critical: true);
    }
  }

  Future<void> _stopListening() async {
    final sub = _micSub;
    _micSub = null;
    if (sub != null) {
      await sub.cancel();
      try {
        await mic.stop();
      } catch (_) {}
    }
    _vad.reset();
    if (inCall || (rtc?.call.phase == CallPhase.active)) {
      _setVoice(VoicePhase.inCall);
    } else if (voice == VoicePhase.listening || voice == VoicePhase.hearing) {
      _setVoice(_userPaused ? VoicePhase.paused : VoicePhase.off);
    }
  }

  void _onPcm(Uint8List bytes) {
    // Still listening while an answer is being prepared, so a command ("stop", "accept") is never lost;
    // deaf only while the app itself talks (and just after), so it never answers its own voice.
    if (_speaking || speaker.speaking || _clock().isBefore(_deafUntil)) {
      if (_vad.inSpeech) _vad.reset();
      return;
    }
    final was = _vad.inSpeech;
    for (final utt in _vad.feed(bytes)) {
      unawaited(_onUtterance(utt));
    }
    if (_busy) return;
    if (_vad.inSpeech != was) _setVoice(_vad.inSpeech ? VoicePhase.hearing : VoicePhase.listening);
  }

  Future<void> _onUtterance(Uint8List pcm) async {
    if (sessionId == null) return;
    if (_busy) return _commandWhileBusy(pcm);
    _busy = true;
    final seq = ++_utteranceSeq;
    _setVoice(VoicePhase.thinking);
    unawaited(haptic?.call(Haptic.heard));
    try {
      // the spoken language is detected each time: the user may switch between English and French
      final tr = await api.transcribe(wavBytes(pcm, sampleRate: vadConfig.sampleRate), 'auto:${lang.code}');
      if (seq != _utteranceSeq) return;
      final text = tr.text.trim();
      if (tr.noiseOnly || text.isEmpty || isSelfEcho(text, _recentlySaid.map((e) => e.$2), uiLabels: uiLabels)) {
        ignoredNoise++; // background noise, a cough, the app's own voice: stay quiet and keep listening
        return;
      }
      lastHeard = text;
      await _followLanguage(tr, text);
      final cmd = callRinging ? (parseCallReply(text) ?? parseCommand(text)) : parseCommand(text);
      if (callRinging) {
        debugPrint('WOL call: reply heard (${text.split(' ').length} words) -> ${cmd?.name ?? 'not understood'}');
      }
      if (cmd == null && callRinging) {
        _promptCallReply(); // never sent to the AI while the phone rings
        return;
      }
      if (cmd == null && !isForAssistant(text)) {
        ignoredNotForMe++; // talk nearby, not a question for the assistant: stay quiet
        return;
      }
      if (guiding &&
          !const {
            VoiceCommand.repeat,
            VoiceCommand.guide,
            VoiceCommand.stopTalking,
            VoiceCommand.stopGuide,
          }.contains(cmd)) {
        _stopGuiding();
      }
      if (cmd != null) {
        await _command(cmd);
        return;
      }
      await _ask(text, seq, asrMs: tr.asrMs, asrModel: tr.model);
    } on ApiException catch (e) {
      if (seq != _utteranceSeq) return;
      announce(
        e.kind == ApiErrorKind.network || e.kind == ApiErrorKind.tls ? t('net.serverDown') : t('voice.error'),
        critical: true,
      );
    } finally {
      _thinkingCue?.cancel();
      // a cancelled utterance (tap / stop) already cleared _busy and moved on; only the current one cleans up
      if (seq == _utteranceSeq) {
        _busy = false;
        _vad.reset();
        if (voice == VoicePhase.thinking) {
          _setVoice(_restingPhase());
        }
      }
    }
  }

  /// Heard while an answer is still being prepared: only a command counts (it wins over the pending answer);
  /// ordinary talk is dropped, as before.
  Future<void> _commandWhileBusy(Uint8List pcm) async {
    if (_commandCheck) return;
    _commandCheck = true;
    try {
      final tr = await api.transcribe(wavBytes(pcm, sampleRate: vadConfig.sampleRate), 'auto:${lang.code}');
      final text = tr.text.trim();
      if (tr.noiseOnly || text.isEmpty || isSelfEcho(text, _recentlySaid.map((e) => e.$2), uiLabels: uiLabels)) {
        return;
      }
      final cmd = callRinging ? (parseCallReply(text) ?? parseCommand(text)) : parseCommand(text);
      if (cmd == null || !_busy) return;
      ++_utteranceSeq; // the pending answer is dropped
      _busy = false;
      _thinkingCue?.cancel();
      _vad.reset();
      lastHeard = text;
      if (voice == VoicePhase.thinking) _setVoice(_restingPhase());
      await _command(cmd);
    } on ApiException {
      // a missed command check is retried by the user; the pending answer is unaffected
    } finally {
      _commandCheck = false;
    }
  }

  /// The helper is calling: stop talking / thinking / guiding so the user can answer at once.
  Future<void> _interruptForCall() async {
    ++_utteranceSeq;
    _busy = false;
    _thinkingCue?.cancel();
    _stopGuiding();
    _vad.reset();
    _lastCallPrompt = _clock();
    if (voice == VoicePhase.thinking) _setVoice(_restingPhase()); // the cancelled answer no longer resets it
    if (_speaking || speaker.speaking) await stopSpeaking();
  }

  void _promptCallReply() {
    final now = _clock();
    if (now.difference(_lastCallPrompt) < callPromptEvery) return;
    _lastCallPrompt = now;
    unawaited(_say(t('call.sayAcceptDecline')));
  }

  Future<void> _ask(String question, int seq, {double? asrMs, String? asrModel}) async {
    lastQuestion = question;
    notifyListeners();
    _thinkingCue?.cancel();
    _thinkingCue = Timer(thinkingCueAfter, () {
      if (seq == _utteranceSeq && voice == VoicePhase.thinking && !speaker.speaking) {
        unawaited(haptic?.call(Haptic.heard)); // still working: felt, not heard (less talking)
      }
    });
    final a = await api.ask(sessionId!, question, lang.code, voice: true, asrMs: asrMs, asrModel: asrModel);
    _thinkingCue?.cancel();
    if (seq != _utteranceSeq) return; // cancelled meanwhile
    lastAnswer = a;
    await _deliver(a);
    _maybeStartGuiding(question, a);
  }

  // ------------------------------------------------------------------------ keep checking the way

  void _maybeStartGuiding(String question, Answer a) {
    final st = a.navState;
    if (st == null || st == 'dark' || st == 'crossing' || !assistanceOn || inCall) return;
    final already = guiding;
    guiding = true;
    _guideQuestion = question;
    _guideState = st;
    _guideUntil = _clock().add(guideDuration);
    _guideTimer?.cancel();
    _guideTimer = Timer.periodic(guideInterval, (_) => unawaited(_guideTick()));
    notifyListeners();
    if (!already) unawaited(_say(t('guide.started')));
  }

  void _stopGuiding({String? say}) {
    if (!guiding) return;
    guiding = false;
    _guideTimer?.cancel();
    _guideTimer = null;
    notifyListeners();
    if (say != null) announce(say, critical: true);
  }

  Future<void> _guideTick() async {
    if (!guiding) return;
    if (!assistanceOn || inCall || _userPaused || sessionId == null) {
      _stopGuiding();
      return;
    }
    if (_clock().isAfter(_guideUntil)) {
      _stopGuiding(say: t('guide.ended'));
      return;
    }
    if (_busy || _speaking || speaker.speaking || _guideInFlight) return; // the user comes first
    _guideInFlight = true;
    final seq = _utteranceSeq;
    try {
      final a = await api.ask(sessionId!, _guideQuestion, lang.code, voice: false, guide: true);
      guideChecks++;
      if (!guiding || seq != _utteranceSeq || _busy || _speaking) return;
      final st = a.navState;
      if (st == null || st == _guideState) return; // nothing new: stay quiet
      _guideState = st;
      lastAnswer = a;
      if (st.startsWith('blocked') || st == 'close' || st == 'door_closed') {
        await haptic?.call(Haptic.warning);
      }
      await _deliver(a);
    } on ApiException {
      // a missed check is not worth an announcement; the next tick tries again
    } finally {
      _guideInFlight = false;
    }
  }

  Future<void> startGuiding() async {
    if (!assistanceOn || sessionId == null) return;
    _busy = false;
    await _ask(t('guide.question'), _utteranceSeq);
  }

  /// Spoken once: by the app's TTS if "Speak answers" is on and a voice exists, otherwise announced for the
  /// screen reader (never both).
  Future<void> _deliver(Answer a) async {
    final canSpeak = speakAnswers && await speaker.hasVoice(lang);
    answerVoiceMissing = speakAnswers && !canSpeak;
    _busy = false;
    if (canSpeak) {
      _setVoice(VoicePhase.speaking);
      await _say(a.spokenText);
    } else {
      _remember(a.text);
      _announce.add(Announcement(a.text, critical: true));
      notifyListeners();
    }
  }

  Future<void> _command(VoiceCommand c) async {
    switch (c) {
      case VoiceCommand.repeat:
        _busy = false;
        await repeatAnswer();
      case VoiceCommand.pause:
        await pauseListening();
      case VoiceCommand.callHelper:
        requestCall();
      case VoiceCommand.endCall:
        endCall();
      case VoiceCommand.acceptCall:
        acceptCall();
      case VoiceCommand.declineCall:
        declineCall();
      case VoiceCommand.help:
        _busy = false;
        await _say(t('voice.help'));
      case VoiceCommand.obstacleOn:
        await setObstacleCues(true);
        _busy = false;
        await _say(t('obstacle.turnedOn'));
      case VoiceCommand.obstacleOff:
        await setObstacleCues(false);
        _busy = false;
        await _say(t('obstacle.turnedOff'));
      case VoiceCommand.stopTalking:
        await speaker.stop();
        _stopGuiding(say: guiding ? t('guide.stopped') : null);
      case VoiceCommand.guide:
        await startGuiding();
      case VoiceCommand.stopGuide:
        _busy = false;
        if (guiding) {
          _stopGuiding(say: t('guide.stopped'));
        } else {
          await _say(t('guide.notGuiding'));
        }
      case VoiceCommand.whereAmI:
        _busy = false;
        await _say(await whereAmI());
      case VoiceCommand.facing:
        _busy = false;
        final h = sensors?.heading;
        await _say(h == null ? t('sense.noCompass') : t('sense.facing', {'dir': CompassMath.cardinal(lang, h)}));
      case VoiceCommand.locationOn:
        _busy = false;
        await _say(await setLocationSharing(true) ? t('sense.locationOn') : t('sense.locationUnavailable'));
      case VoiceCommand.locationOff:
        _busy = false;
        await setLocationSharing(false);
        await _say(t('sense.locationOff'));
      case VoiceCommand.emergency:
        _busy = false;
        await emergency();
      case VoiceCommand.steps:
        _busy = false;
        await _say(t('sense.steps', {'n': sensors?.steps ?? 0}));
    }
  }

  // ------------------------------------------------------------------------ phone sensors

  StreamSubscription<SenseEvent>? _senseSub;
  Capabilities? capabilities;
  DateTime _lastTiltHint = DateTime.fromMillisecondsSinceEpoch(0);

  Future<void> _startSensors() async {
    final s = sensors;
    if (s == null) return;
    try {
      capabilities = await s.capabilities();
      rtc?.sendInfo({'type': 'capabilities', ...capabilities!.toJson()});
      await _senseSub?.cancel();
      _senseSub = s.events.listen(_onSense);
      await s.start(location: locationSharing);
    } catch (_) {
      // a sensor problem never stops assistance
    }
  }

  void _onSense(SenseEvent e) {
    switch (e) {
      case MotionState(:final walking, :final turning):
        rtc?.sendInfo({'type': 'motion', 'walking': walking, 'turning': turning});
      case LocationUpdate(:final fix):
        if (locationSharing) {
          rtc?.sendInfo({'type': 'location', ...fix.toJson(), 'heading': sensors?.heading});
        }
      case TiltHint(:final kind):
        final now = _clock();
        if (now.difference(_lastTiltHint) < const Duration(seconds: 60) || _speaking || _busy || inCall) return;
        _lastTiltHint = now;
        announce(t(kind == 'down' ? 'sense.tiltDown' : 'sense.tiltUp'));
      case FloorChange(:final floors, :final byStairs):
        final n = floors.abs();
        final key = floors > 0 ? 'sense.floorUp' : 'sense.floorDown';
        announce(t(key, {'n': n, 'how': t(byStairs ? 'sense.byStairs' : 'sense.byLift')}));
    }
  }

  Future<bool> setLocationSharing(bool on) async {
    final s = sensors;
    if (on) {
      if (s == null || !await s.enableLocation()) return false;
    } else {
      s?.disableLocation();
      rtc?.sendInfo({'type': 'location', 'cleared': true});
    }
    locationSharing = on;
    await store.write('locationSharing', on ? '1' : '0');
    notifyListeners();
    return true;
  }

  /// "Where am I?": street, area, city from the phone's geocoder, the facing direction, and an honest accuracy.
  Future<String> whereAmI() async {
    final s = sensors;
    if (s == null) return t('sense.locationUnavailable');
    final fix = await s.currentFix();
    if (fix == null) return t(locationSharing ? 'sense.noFix' : 'sense.locationAsk');
    final place = await s.placeOf(fix, lang);
    final parts = <String>[];
    final acc = fix.accuracyM.round();
    // A street or landmark is only said when the fix can tell streets apart; otherwise only the area.
    final precise = acc <= 50;
    final names = place == null
        ? <String>[]
        : (precise
                  ? [
                      place.landmark,
                      place.street,
                      place.area,
                      place.city ?? (place.area == null ? place.district : null),
                    ]
                  : [place.locality, if (place.area != null) place.city])
              .whereType<String>()
              .fold<List<String>>(
                [],
                (out, n) => out.any((o) => o.toLowerCase() == n.toLowerCase()) ? out : (out..add(n)),
              );
    if (names.isNotEmpty) {
      parts.add(t(precise ? 'sense.youAreOn' : 'sense.roughly', {'where': names.join(', ')}));
    } else {
      parts.add(t('sense.noAddress'));
    }
    final h = s.heading;
    if (h != null) parts.add(t('sense.facing', {'dir': CompassMath.cardinal(lang, h)}));
    parts.add(t(acc > 25 ? 'sense.accuracyPoor' : 'sense.accuracy', {'m': acc}));
    if (locationSharing) rtc?.sendInfo({'type': 'location', ...fix.toJson(), 'heading': h});
    return parts.join(' ');
  }

  /// "Emergency": share the position once (even if sharing is off - the user asked for help) and call the helper.
  Future<void> emergency() async {
    final fix = await sensors?.currentFix();
    rtc?.sendInfo({'type': 'emergency', if (fix != null) ...fix.toJson(), 'heading': sensors?.heading});
    announce(t(fix != null ? 'sense.emergencySent' : 'sense.emergencyNoFix'), critical: true);
    requestCall();
  }

  /// The one big button: stop talking -> cancel a question in progress -> pause -> resume.
  Future<void> mainAction() async {
    unawaited(haptic?.call(Haptic.tap));
    switch (voice) {
      case VoicePhase.speaking:
        await stopSpeaking();
      case VoicePhase.thinking:
        _utteranceSeq++;
        _busy = false;
        _thinkingCue?.cancel();
        _setVoice(_restingPhase());
        announce(t('voice.cancelled'), critical: true);
      case VoicePhase.listening || VoicePhase.hearing:
        await pauseListening();
      case VoicePhase.paused || VoicePhase.micDenied || VoicePhase.off:
        if (!assistanceOn) return;
        await resumeListening();
      case VoicePhase.inCall:
        return;
    }
  }

  Future<void> pauseListening() async {
    _stopGuiding();
    _userPaused = true;
    _busy = false;
    await _stopListening();
    _setVoice(VoicePhase.paused);
    announce(t('voice.paused'), critical: true);
  }

  Future<void> resumeListening() async {
    _userPaused = false;
    await _startListening();
    if (micOn) announce(t('voice.resumed'), critical: true);
  }

  Future<void> repeatAnswer() async {
    final a = lastAnswer;
    if (a == null) {
      await _say(t('voice.nothingToRepeat'));
      return;
    }
    _setVoice(VoicePhase.speaking);
    await _say(a.spokenText);
  }

  Future<void> stopSpeaking() async {
    await speaker.stop();
    _speaking = false;
    _deafUntil = _clock().add(echoTail);
    if (voice == VoicePhase.speaking) _setVoice(_restingPhase());
  }

  // ------------------------------------------------------------------------ calls (UI and voice actions)

  void requestCall() => rtc == null ? announce(t('call.offline'), critical: true) : rtc!.requestCall();
  void acceptCall() => rtc?.acceptCall();
  void declineCall() => rtc?.declineCall();
  void endCall() => rtc?.endCall();

  /// The "End call" / "Cancel" BUTTON. It appears where "Accept" / "Call helper" was, so a second tap meant for
  /// that button (nothing seemed to happen yet) would hang up at once: taps in the first [endTapGuard] after the
  /// call changed state are ignored.
  /// Saying "end the call" always works.
  void endCallButton() {
    if (rtc?.call.phase != CallPhase.idle && _clock().difference(_callActiveAt) < endTapGuard) return;
    endCall();
  }

  void toggleMute() => rtc?.setCallMuted(!(rtc?.userMuted ?? false));

  // ------------------------------------------------------------------------ settings & privacy

  Future<void> setSpeakAnswers(bool v) async {
    speakAnswers = v;
    await store.write('speakAnswers', v ? '1' : '0');
    notifyListeners();
  }

  Future<void> setSpeakStatus(bool v) async {
    speakStatus = v;
    await store.write('speakStatus', v ? '1' : '0');
    notifyListeners();
  }

  Future<void> setSpeechRate(double v) async {
    speechRate = v;
    await store.write('speechRate', '$v');
    notifyListeners();
  }

  /// Erase the current (or last) session: media, rows and vectors on the laptop. Returns the message to show.
  Future<String> eraseSession() async {
    final sid = sessionId ?? lastSessionId;
    if (sid == null) return t('privacy.eraseNone');
    if (sessionId != null) await stopAssistance();
    try {
      final d = await api.eraseSession(sid);
      lastSessionId = null;
      await store.write('lastSessionId', null);
      final msg = t('privacy.erased', {
        'frames': d.frames,
        'vectors': d.vectors,
        'files': d.files,
        'queries': d.queries,
      });
      announce(msg, critical: true);
      return msg;
    } on ApiException catch (e) {
      if (e.kind == ApiErrorKind.notFound) {
        lastSessionId = null;
        await store.write('lastSessionId', null);
        return t('privacy.eraseNone');
      }
      final msg = t('privacy.eraseFailed', {'detail': e.message});
      announce(msg, critical: true);
      return msg;
    }
  }

  Future<void> unpair() async {
    if (assistanceOn) await stopAssistance();
    try {
      await api.unpairSelf();
    } on ApiException {
      // offline: the token is still forgotten locally; an admin can revoke it on the dashboard
    }
    await _forgetToken();
    announce(t('privacy.unpaired'));
  }

  Future<void> _forgetToken() async {
    token = null;
    sessionId = null;
    await store.write('token', null);
    notifyListeners();
  }

  @override
  void dispose() {
    _guideTimer?.cancel();
    _thinkingCue?.cancel();
    _obstacleClear?.cancel();
    unawaited(_stopListening());
    unawaited(_teardownRtc(rtc));
    _announce.close();
    super.dispose();
  }
}
