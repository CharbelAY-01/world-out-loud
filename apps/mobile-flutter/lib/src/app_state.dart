import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'l10n.dart';
import 'net/api.dart';
import 'rtc/rtc_controller.dart';
import 'speech.dart';

/// Persistent key/value storage (preferences + the device token, which goes to secure storage).
abstract class Store {
  Future<String?> read(String key);
  Future<void> write(String key, String? value);
}

enum AskPhase { idle, listening, transcribing, answering, speaking, done, error }

class Announcement {
  Announcement(this.text, {this.critical = false});
  final String text;
  final bool critical;
}

typedef ApiFactory = Api Function(String baseUrl, String? token);
typedef RtcFactory = RtcController Function(Api api, String token, String sessionId);

/// App-wide state for the phone (ChangeNotifier; UI in lib/src/ui). All network, media and speech parts are
/// injected so widget tests can run without a phone or a server.
class AppState extends ChangeNotifier {
  AppState({
    required this.store,
    required this.apiFactory,
    required this.rtcFactory,
    required this.speaker,
    required this.recorder,
    this.keepAwake,
    this.maxQuestion = const Duration(seconds: 30),
  });

  final Store store;
  final ApiFactory apiFactory;
  final RtcFactory rtcFactory;
  final Speaker speaker;
  final QuestionRecorder recorder;
  final Future<void> Function(bool on)? keepAwake;
  final Duration maxQuestion;

  // ------------------------------------------------------------------------ persisted
  Lang lang = Lang.en;
  bool langChosen = false;
  bool consented = false;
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
  AskPhase askPhase = AskPhase.idle;
  String? askError;
  String? lastQuestion;
  Answer? lastAnswer;
  bool answerVoiceMissing = false;
  String? lastAnnouncement;
  final _announce = StreamController<Announcement>.broadcast();
  Stream<Announcement> get announcements => _announce.stream;
  StreamSubscription<RtcEvent>? _rtcSub;
  Timer? _maxRec;

  String t(String key, [Map<String, Object?> args = const {}]) => tr(lang, key, args);

  bool get paired => token != null && token!.isNotEmpty;
  bool get assistanceOn => rtc != null && rtc!.state != RtcState.stopped && rtc!.state != RtcState.failed;
  Api get api => apiFactory(server, token);

  Future<void> load() async {
    lang = langFromCode(await store.read('lang'));
    langChosen = await store.read('langChosen') == '1';
    consented = await store.read('consented') == '1';
    server = (await store.read('server')) ?? defaultServer;
    token = await store.read('token');
    lastSessionId = await store.read('lastSessionId');
    speakAnswers = (await store.read('speakAnswers')) != '0';
    speakStatus = (await store.read('speakStatus')) != '0';
    speechRate = double.tryParse(await store.read('speechRate') ?? '') ?? 0.5;
    loaded = true;
    notifyListeners();
  }

  // ------------------------------------------------------------------------ announcements

  /// Status message: always announced to the screen reader; also spoken by the app if "Spoken status" is on.
  void announce(String text, {bool critical = false, bool speak = true}) {
    lastAnnouncement = text;
    _announce.add(Announcement(text, critical: critical));
    if (speak && speakStatus) unawaited(_say(text));
    notifyListeners();
  }

  Future<void> _say(String text) async {
    rtc?.duckHelper(true);
    try {
      await speaker.speak(text, lang, rate: speechRate);
    } finally {
      rtc?.duckHelper(false);
    }
  }

  Future<void> hearInstructions(String text) async {
    if (speaker.speaking) return speaker.stop();
    await speaker.speak(text, lang, rate: speechRate);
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
    await store.write('consented', '1');
    notifyListeners();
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
      _rtcSub = c.events.listen(_onRtcEvent);
      await keepAwake?.call(true);
      await c.start();
    } on ApiException catch (e) {
      announce(switch (e.kind) {
        ApiErrorKind.auth => t('err.auth'),
        ApiErrorKind.network || ApiErrorKind.tls => t('net.serverDown'),
        _ => t('ask.phase.error'),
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
    await _cancelQuestion();
    await speaker.stop();
    await _teardownRtc(c);
    sessionId = null;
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
      await c.stop();
    }
    rtc = null;
    notifyListeners();
  }

  void _onRtcEvent(RtcEvent e) {
    switch (e) {
      case Connected(:final first):
        announce(first ? t('live.announce.connected') : t('live.announce.restored'), critical: true);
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
        unawaited(keepAwake?.call(false));
      case CallChanged(:final prev, :final next):
        _announceCall(prev, next);
      case CallErrorEvent(:final code):
        announce(switch (code) {
          'no-helper' => t('call.noHelper'),
          'offline' => t('call.offline'),
          _ => t('call.notAllowed'),
        }, critical: true);
      case CallMicDenied():
        announce(t('call.micDenied'), critical: true);
    }
  }

  void _announceCall(CallInfo prev, CallInfo next) {
    final name = next.operatorName;
    if (next.phase == CallPhase.ringing && next.initiator == 'operator') {
      // the incoming-call dialog takes focus and is read by the screen reader; the app also says it (if enabled)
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

  // ------------------------------------------------------------------------ calls (UI actions)

  void requestCall() => rtc == null ? announce(t('call.offline'), critical: true) : rtc!.requestCall();
  void acceptCall() => rtc?.acceptCall();
  void declineCall() => rtc?.declineCall();
  void endCall() => rtc?.endCall();
  void toggleMute() => rtc?.setCallMuted(!(rtc?.userMuted ?? false));

  // ------------------------------------------------------------------------ AI questions

  /// "Ask AI" is a toggle: first tap starts recording, second tap stops and sends (no hold gesture).
  Future<void> toggleAsk() async {
    if (askPhase == AskPhase.listening) return _stopAndSend();
    if (askPhase == AskPhase.transcribing || askPhase == AskPhase.answering) return;
    if (sessionId == null) {
      announce(t('call.offline'), critical: true);
      return;
    }
    await speaker.stop();
    if (!await recorder.hasPermission()) {
      _askFailed(t('ask.micDenied'));
      return;
    }
    await rtc?.pauseCallMicForAi(true);
    try {
      await recorder.start();
    } catch (_) {
      await rtc?.pauseCallMicForAi(false);
      _askFailed(t('ask.micDenied'));
      return;
    }
    _setAsk(AskPhase.listening);
    _maxRec?.cancel();
    _maxRec = Timer(maxQuestion, () {
      if (askPhase == AskPhase.listening) unawaited(_stopAndSend());
    });
  }

  Future<void> _stopAndSend() async {
    _maxRec?.cancel();
    File? f;
    try {
      f = await recorder.stop();
    } finally {
      await rtc?.pauseCallMicForAi(false);
    }
    if (f == null) return _askFailed(t('ask.empty'));
    _setAsk(AskPhase.transcribing);
    try {
      final tr = await api.transcribe(f, lang.code);
      if (tr.text.trim().isEmpty) return _askFailed(t('ask.empty'));
      await _answer(tr.text.trim(), voice: true, asrMs: tr.asrMs, asrModel: tr.model);
    } on ApiException catch (e) {
      _askFailed(
        e.kind == ApiErrorKind.network || e.kind == ApiErrorKind.tls ? t('net.serverDown') : t('ask.phase.error'),
      );
    } finally {
      try {
        await f.delete();
      } catch (_) {}
    }
  }

  Future<void> askText(String text) async {
    final q = text.trim();
    if (q.isEmpty || sessionId == null) return;
    if (askPhase == AskPhase.listening) await _cancelQuestion();
    try {
      await _answer(q, voice: false);
    } on ApiException catch (e) {
      _askFailed(
        e.kind == ApiErrorKind.network || e.kind == ApiErrorKind.tls ? t('net.serverDown') : t('ask.phase.error'),
      );
    }
  }

  Future<void> _answer(String question, {required bool voice, double? asrMs, String? asrModel}) async {
    lastQuestion = question;
    _setAsk(AskPhase.answering);
    final a = await api.ask(sessionId!, question, lang.code, voice: voice, asrMs: asrMs, asrModel: asrModel);
    lastAnswer = a;
    await _deliver(a);
  }

  /// Spoken once: by the app's TTS if "Speak answers" is on and a voice exists, otherwise announced for the
  /// screen reader (never both).
  Future<void> _deliver(Answer a) async {
    final canSpeak = speakAnswers && await speaker.hasVoice(lang);
    answerVoiceMissing = speakAnswers && !canSpeak;
    if (canSpeak) {
      _setAsk(AskPhase.speaking);
      await _say(a.spokenText);
      _setAsk(AskPhase.done);
    } else {
      _setAsk(AskPhase.done);
      _announce.add(Announcement(a.text, critical: true));
    }
  }

  Future<void> repeatAnswer() async {
    final a = lastAnswer;
    if (a == null) return;
    _setAsk(AskPhase.speaking);
    await _say(a.spokenText);
    _setAsk(AskPhase.done);
  }

  Future<void> stopSpeaking() async {
    await speaker.stop();
    if (askPhase == AskPhase.speaking) _setAsk(AskPhase.done);
  }

  Future<void> _cancelQuestion() async {
    _maxRec?.cancel();
    if (askPhase == AskPhase.listening) {
      await recorder.cancel();
      await rtc?.pauseCallMicForAi(false);
      _setAsk(AskPhase.idle);
    }
  }

  void _askFailed(String message) {
    askError = message;
    _setAsk(AskPhase.error);
    announce(message, critical: true);
  }

  void _setAsk(AskPhase p) {
    askPhase = p;
    if (p != AskPhase.error) askError = null;
    notifyListeners();
  }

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
    _maxRec?.cancel();
    unawaited(_teardownRtc(rtc));
    _announce.close();
    super.dispose();
  }
}
