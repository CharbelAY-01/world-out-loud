import 'dart:async';

import 'package:flutter/foundation.dart';

import 'l10n.dart';
import 'net/api.dart';
import 'net/discovery.dart';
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

/// The question the voice setup is asking right now.
enum SetupStep { none, permissions, language, consent, obstacle }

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
    this.noticeRepeatGap = const Duration(seconds: 20),
    this.guideInterval = const Duration(seconds: 4),
    this.guideDuration = const Duration(seconds: 60),
    this.callPromptEvery = const Duration(seconds: 6),
    this.endTapGuard = const Duration(seconds: 2),
    this.requestPermissions,
    this.autoStart = true,
    this.initialLang = Lang.en,
    this.pairPollEvery = const Duration(seconds: 2),
    this.pairRepeatEvery = const Duration(seconds: 20),
    this.setupRepromptGap = const Duration(seconds: 4),
    this.setupRepeatEvery = const Duration(seconds: 20),
    this.setupMaxRepeats = 5,
    this.discovery,
    this.builtInServer = defaultServer,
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

  /// The same proactive notice ("New readable text appeared...") is not spoken again within this gap.
  final Duration noticeRepeatGap;

  /// While the phone rings, an unclear reply re-prompts "say accept or decline" at most this often.
  final Duration callPromptEvery;
  final Duration endTapGuard;
  final DateTime Function() _clock;

  /// Asks Android for camera + microphone + location in ONE go (the dialogs need a tap: TalkBack double-tap or
  /// someone nearby). Returns whether the microphone is allowed. Null in tests that do not need it.
  final Future<bool> Function()? requestPermissions;

  /// Start assistance by itself when the app opens / comes back to the foreground once setup is complete.
  final bool autoStart;

  /// Language used before the user chose one (the phone's own language).
  final Lang initialLang;

  /// Helper-approval pairing: how often the phone asks the laptop, and how often it repeats the waiting message.
  final Duration pairPollEvery, pairRepeatEvery;

  /// Voice setup: an unclear answer re-prompts at most every [setupRepromptGap]; silence re-asks every
  /// [setupRepeatEvery], at most [setupMaxRepeats] times (then it keeps listening quietly).
  final Duration setupRepromptGap, setupRepeatEvery;
  final int setupMaxRepeats;

  /// Finds the laptop again when its address changed (null in tests that do not need it).
  final ServerDiscovery? discovery;

  /// The laptop address built into the app (tried after the saved one).
  final String builtInServer;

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
  bool _commandCheck = false; // one "is this a command?" check at a time while an answer is in progress

  /// Sentences heard that were not meant for the assistant (a conversation nearby), ignored silently.
  int ignoredNotForMe = 0;

  /// Sentences heard while paused that were not "resume" / "stop assistance" (ignored, never answered).
  int ignoredWhilePaused = 0;

  /// "Erase my session" asks "say yes ... or no"; the reply must come within this window.
  Duration eraseConfirmWindow = const Duration(seconds: 30);
  DateTime? _eraseAskedAt;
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
  DateTime _guideStarted = DateTime.fromMillisecondsSinceEpoch(0);
  String? _guideState;
  bool _walking = false; // from the step detector
  /// While the user keeps walking the checks go on, up to this many times [guideDuration].
  static const guideMaxSpans = 3;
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
    lang = langFromCode(await store.read('lang') ?? initialLang.code);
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
    if (_disposed) return;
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
  Future<void> _say(String text, {Lang? inLang}) async {
    _remember(text);
    _speaking = true;
    if (voice == VoicePhase.listening || voice == VoicePhase.hearing) _setVoice(VoicePhase.speaking);
    rtc?.duckHelper(true);
    try {
      await speaker.speak(text, inLang ?? lang, rate: speechRate);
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
    if (!assistanceOn && !setupListening) return VoicePhase.off;
    if (inCall) return VoicePhase.inCall;
    if (_userPaused && assistanceOn) return VoicePhase.paused; // the microphone stays on for "resume"
    if (micOn) return VoicePhase.listening;
    if (voice == VoicePhase.micDenied) return VoicePhase.micDenied;
    return VoicePhase.off;
  }

  /// Paused by the user: answers nothing, only listens for a wake phrase ("resume") or "stop assistance".
  bool get paused => _userPaused;

  void _setVoice(VoicePhase v) {
    if (voice == v) return;
    voice = v;
    notifyListeners();
  }

  // ------------------------------------------------------------------------ app open / foreground

  /// Times the app was opened or came back to the foreground (the lifecycle hook in the UI calls [appOpened]).
  int appOpenedCount = 0;
  bool _disposed = false;

  /// The app opened or came back to the foreground: continue whatever comes next, by voice. Not paired -> ask the
  /// helper to approve this phone; setup not finished -> voice setup; otherwise start assistance by itself.
  Future<void> appOpened() async {
    appOpenedCount++;
    if (!loaded || _disposed) return;
    if (!assistanceOn && !starting) await rediscoverServer(); // the laptop may have a new address
    if (!paired) return startPairRequest();
    if (!setupComplete) return startVoiceSetup();
    if (autoStart && !assistanceOn && !starting) await startAssistance();
  }

  /// The app went to the background: no listening for setup answers while the user is elsewhere.
  Future<void> appBackgrounded() async {
    if (_setupRunning) await _stopSetup();
  }

  // ------------------------------------------------------------------------ pairing by helper approval

  /// idle | waiting | unreachable | denied | noServer | tls | busy
  String pairStatus = 'idle';
  PairRequest? pairRequest;
  Timer? _pairTimer;
  bool _pairBusy = false;
  DateTime _lastPairSpoken = DateTime.fromMillisecondsSinceEpoch(0);
  String? _lastPairProblem;

  static String spacedDigits(String n) => n.split('').join(' ');

  /// Before the user chose a language (pairing comes first), messages are said in English AND French, each with
  /// its own voice ("Hello ... / Bonjour ..."); afterwards only in the chosen language.
  void _announcePairing(String key, Map<String, Object?> args, {bool critical = false}) {
    if (_disposed) return;
    if (langChosen) return announce(t(key, args), critical: critical);
    final en = tr(Lang.en, key, args), fr = tr(Lang.fr, key, args);
    lastAnnouncement = '$en\n$fr';
    _announce.add(Announcement('$en $fr', critical: critical));
    notifyListeners();
    unawaited(() async {
      await _say(en, inLang: Lang.en);
      await _say(fr, inLang: Lang.fr);
    }());
  }

  /// "Hello, this is World Out Loud. Your helper needs to approve this phone on the laptop. The number is 4 2 7."
  /// Nothing is recorded or listened to before the helper approves: this is only a request with a name.
  Future<void> startPairRequest() async {
    if (paired || _pairBusy || _pairTimer != null || pairRequest != null) return;
    if (server.trim().isEmpty) await rediscoverServer();
    if (server.trim().isEmpty) {
      _pairProblem('noServer', 'pairReq.noServer');
      return;
    }
    await _newPairRequest(renewed: false);
  }

  /// Stops asking the laptop (a code was used instead; also tests).
  void stopPairRequest() {
    _pairTimer?.cancel();
    _pairTimer = null;
    pairRequest = null;
    if (pairStatus == 'waiting') pairStatus = 'idle';
  }

  void _pairProblem(String kind, String key) {
    if (pairStatus != kind) {
      pairStatus = kind;
      notifyListeners();
    }
    if (_lastPairProblem == kind) return; // said once; the phone keeps trying quietly
    _lastPairProblem = kind;
    _announcePairing(key, const {}, critical: true);
  }

  Future<void> _newPairRequest({required bool renewed}) async {
    _pairBusy = true;
    try {
      final r = await apiFactory(server, null).requestPairing(t('pair.nameDefault'));
      if (paired || _disposed) return;
      pairRequest = r;
      pairStatus = 'waiting';
      _lastPairProblem = null;
      _lastPairSpoken = _clock();
      _announcePairing(renewed ? 'pairReq.renewed' : 'pairReq.hello', {
        'digits': spacedDigits(r.number),
      }, critical: true);
    } on ApiException catch (e) {
      _pairProblem(
        switch (e.kind) {
          ApiErrorKind.tls => 'tls',
          ApiErrorKind.rateLimited => 'busy',
          _ => 'unreachable',
        },
        switch (e.kind) {
          ApiErrorKind.tls => 'pair.err.tls',
          ApiErrorKind.rateLimited => 'pair.err.rate',
          _ => 'pairReq.unreachable',
        },
      );
    } finally {
      _pairBusy = false;
    }
    _schedulePairPoll();
  }

  void _schedulePairPoll() {
    _pairTimer?.cancel();
    _pairTimer = null;
    if (paired || _disposed || pairStatus == 'denied') return;
    // without a request (laptop unreachable), try again less often
    _pairTimer = Timer(pairRequest == null ? pairPollEvery * 5 : pairPollEvery, () => unawaited(_pairTick()));
  }

  Future<void> _pairTick() async {
    _pairTimer = null;
    if (paired || _disposed) return;
    final r = pairRequest;
    if (r == null) {
      await rediscoverServer(); // unreachable so far: maybe the laptop has a new address
      return _newPairRequest(renewed: false);
    }
    try {
      final p = await apiFactory(server, null).pollPairing(r);
      if (!identical(r, pairRequest) || paired) return; // stopped meanwhile
      switch (p.status) {
        case 'approved' when p.token != null:
          pairRequest = null;
          pairStatus = 'idle';
          token = p.token;
          await store.write('server', server);
          await store.write('token', p.token);
          notifyListeners();
          _announcePairing('pairReq.approved', const {}, critical: true);
          unawaited(appOpened()); // next: voice setup, or assistance
          return;
        case 'denied':
          pairRequest = null;
          pairStatus = 'denied';
          notifyListeners();
          _announcePairing('pairReq.denied', const {}, critical: true);
          return; // asks again when the app is opened again
        default:
          if (pairStatus != 'waiting') {
            pairStatus = 'waiting';
            _lastPairProblem = null;
            notifyListeners();
          }
          final now = _clock();
          if (now.difference(_lastPairSpoken) >= pairRepeatEvery) {
            _lastPairSpoken = now;
            _announcePairing('pairReq.waiting', {'digits': spacedDigits(r.number)});
          }
      }
    } on ApiException catch (e) {
      if (e.kind == ApiErrorKind.notFound) {
        pairRequest = null; // expired (10 minutes): a new number
        return _newPairRequest(renewed: true);
      }
      _pairProblem(
        e.kind == ApiErrorKind.tls ? 'tls' : 'unreachable',
        e.kind == ApiErrorKind.tls ? 'pair.err.tls' : 'pairReq.unreachable',
      );
    }
    _schedulePairPoll();
  }

  // ------------------------------------------------------------------------ onboarding (by voice; buttons too)

  bool get setupComplete => langChosen && consented && obstacleChosen;

  /// The question being asked by voice right now (shown in large text for a sighted helper).
  SetupStep setupStep = SetupStep.none;
  String? setupPrompt;
  bool _setupRunning = false;
  DateTime _lastSetupPrompt = DateTime.fromMillisecondsSinceEpoch(0);
  int _setupRepeats = 0;

  /// The user said "no" to the consent: the app said goodbye and stays idle until it is opened again.
  bool setupDeclined = false;

  bool get setupListening =>
      _setupRunning &&
      (setupStep == SetupStep.language || setupStep == SetupStep.consent || setupStep == SetupStep.obstacle);

  /// After pairing: the app speaks each question and listens for the answer (the on-screen buttons still work).
  /// 1. permissions (camera + microphone + location in one go: the microphone is needed to hear the answers),
  /// 2. language, 3. consent, 4. obstacle warnings. Then assistance starts by itself.
  Future<void> startVoiceSetup() async {
    if (_setupRunning || setupComplete || !paired || _disposed) return;
    _setupRunning = true;
    setupDeclined = false;
    if (requestPermissions != null && await store.read('permsAsked') != '1') {
      _setStep(SetupStep.permissions, t('setup.permissions'));
      await _sayBoth('setup.permissions');
      try {
        await requestPermissions!();
      } catch (_) {
        // no dialog possible: the microphone check below tells the user
      }
      await store.write('permsAsked', '1');
    }
    if (!_setupRunning) return;
    if (!await mic.hasPermission()) {
      await _stopSetup();
      _announcePairing('setup.micMissing', const {}, critical: true);
      return;
    }
    await _askNext();
  }

  String _prompt(SetupStep s, {bool short = false}) => switch (s) {
    SetupStep.language => t('setup.askLanguage'),
    SetupStep.consent => t(short ? 'setup.askConsentShort' : 'setup.askConsent'),
    SetupStep.obstacle => t(short ? 'setup.askObstacleShort' : 'setup.askObstacle'),
    _ => '',
  };

  void _setStep(SetupStep s, String? prompt) {
    setupStep = s;
    setupPrompt = prompt;
    notifyListeners();
  }

  Future<void> _askNext() async {
    if (!_setupRunning) return;
    final step = !langChosen
        ? SetupStep.language
        : !consented
        ? SetupStep.consent
        : !obstacleChosen
        ? SetupStep.obstacle
        : SetupStep.none;
    if (step == SetupStep.none) return _finishSetup();
    _setupRepeats = 0;
    _setStep(step, _prompt(step));
    await _sayPrompt(_prompt(step));
    await _startListening();
  }

  Future<void> _sayPrompt(String text, {bool unclear = false}) async {
    _lastSetupPrompt = _clock();
    if (setupStep == SetupStep.language && !langChosen) {
      // nobody knows the user's language yet: each half in its own voice
      if (unclear) await _sayBoth('setup.unclear');
      await _say('Say English,', inLang: Lang.en);
      await _say('ou dites Français.', inLang: Lang.fr);
    } else {
      await _say(unclear ? '${t('setup.unclear')} $text' : text);
    }
    _lastSetupPrompt = _clock();
  }

  /// Says [key] in the chosen language, or in English then French before a language was chosen.
  Future<void> _sayBoth(String key) async {
    if (langChosen) return _say(t(key));
    await _say(tr(Lang.en, key), inLang: Lang.en);
    await _say(tr(Lang.fr, key), inLang: Lang.fr);
  }

  /// An answer that was not understood: say so and ask again (short), at most every [setupRepromptGap].
  Future<void> _reprompt() async {
    if (_clock().difference(_lastSetupPrompt) < setupRepromptGap) return;
    await _sayPrompt(_prompt(setupStep, short: true), unclear: true);
  }

  /// Silence after a question: ask again every [setupRepeatEvery], a few times (driven by the microphone stream,
  /// so no timer runs when nothing listens).
  void _maybeRepeatSetupQuestion() {
    if (!setupListening || _busy || _speaking || _setupRepeats >= setupMaxRepeats) return;
    if (_clock().difference(_lastSetupPrompt) < setupRepeatEvery) return;
    _setupRepeats++;
    unawaited(_sayPrompt(_prompt(setupStep, short: _setupRepeats > 1)));
  }

  Future<void> _stopSetup() async {
    _setupRunning = false;
    _setStep(SetupStep.none, null);
    _utteranceSeq++;
    _busy = false;
    await _stopListening();
    if (!assistanceOn) _setVoice(VoicePhase.off);
  }

  Future<void> _finishSetup() async {
    await _stopSetup();
    await _say(t('setup.done'));
    if (autoStart && !_disposed) await startAssistance();
  }

  Future<void> _onSetupUtterance(Uint8List pcm) async {
    if (_busy) return;
    _busy = true;
    final seq = ++_utteranceSeq;
    unawaited(haptic?.call(Haptic.heard));
    try {
      final tr = await api.transcribe(wavBytes(pcm, sampleRate: vadConfig.sampleRate), 'auto:${lang.code}');
      if (seq != _utteranceSeq || !setupListening) return;
      final text = tr.text.trim();
      if (tr.noiseOnly || text.isEmpty || isSelfEcho(text, _recentlySaid.map((e) => e.$2), uiLabels: uiLabels)) {
        ignoredNoise++;
        return;
      }
      lastHeard = text;
      notifyListeners();
      await _setupAnswer(text, tr);
    } on ApiException catch (e) {
      if (seq != _utteranceSeq) return;
      announce(
        e.kind == ApiErrorKind.network || e.kind == ApiErrorKind.tls ? t('net.serverDown') : t('voice.error'),
        critical: true,
      );
    } finally {
      if (seq == _utteranceSeq) {
        _busy = false;
        _vad.reset();
      }
    }
  }

  Future<void> _setupAnswer(String text, Transcript tr) async {
    final cmd = parseCommand(text);
    if (cmd == VoiceCommand.repeat || cmd == VoiceCommand.help) {
      await _sayPrompt(_prompt(setupStep));
      return;
    }
    switch (setupStep) {
      case SetupStep.language:
        final l = parseLanguageChoice(text, detected: tr.language, probability: tr.languageProbability);
        if (l == null) return _reprompt();
        await chooseLanguage(l, fromVoice: true);
        await _say(t('lang.switched'));
        await _askNext();
      case SetupStep.consent:
        final yes = parseYesNo(text);
        if (yes == null) return _reprompt();
        if (!yes) return declineConsent();
        await acceptConsent(fromVoice: true);
        await _askNext();
      case SetupStep.obstacle:
        final yes = cmd == VoiceCommand.obstacleOn
            ? true
            : cmd == VoiceCommand.obstacleOff
            ? false
            : parseYesNo(text);
        if (yes == null) return _reprompt();
        await chooseObstacleCues(yes, fromVoice: true);
        await _say(yes ? t('obstacle.turnedOn') : t('setup.obstacleNo'));
        await _askNext();
      default:
        return;
    }
  }

  /// "No" to the consent: goodbye; nothing is shared and nothing listens until the app is opened again.
  Future<void> declineConsent() async {
    await _stopSetup();
    setupDeclined = true;
    notifyListeners();
    announce(t('setup.consentNo'), critical: true);
  }

  Future<void> chooseLanguage(Lang l, {bool fromVoice = false}) async {
    lang = l;
    langChosen = true;
    await store.write('lang', l.code);
    await store.write('langChosen', '1');
    rtc?.obstacleLang = lang.code; // answers, voice and obstacle warnings follow the user's language
    if (obstacleCues) rtc?.setObstacleCues(true);
    _updateSession(language: l.code); // the laptop words its notices in the session language
    notifyListeners();
    if (!fromVoice) _tappedDuringSetup();
  }

  Future<void> acceptConsent({bool fromVoice = false}) async {
    consented = true;
    setupDeclined = false;
    await store.write('consented2', '1');
    notifyListeners();
    if (!fromVoice) _tappedDuringSetup();
  }

  Future<void> chooseObstacleCues(bool on, {bool fromVoice = false}) async {
    obstacleChosen = true;
    await store.write('obstacleChosen', '1');
    await setObstacleCues(on);
    if (!fromVoice) _tappedDuringSetup();
  }

  /// A button was tapped instead of answering by voice: the spoken setup moves on to the next question (and
  /// assistance starts by itself once the last one is answered).
  void _tappedDuringSetup() {
    if (_setupRunning) {
      _utteranceSeq++; // an answer being transcribed is no longer needed
      _busy = false;
      unawaited(speaker.stop().then((_) => _askNext()));
    } else if (paired && setupComplete && autoStart && !assistanceOn && !starting) {
      unawaited(startAssistance());
    }
  }

  /// Fallback: pair with a 6-digit code from the dashboard. Returns null on success, else a user-facing error.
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
      stopPairRequest();
      server = url;
      token = tok;
      await store.write('server', url);
      await store.write('token', tok);
      announce(t('pair.success'));
      notifyListeners();
      unawaited(appOpened());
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

  Future<void> startAssistance({bool afterDiscovery = false}) async {
    if (starting || assistanceOn || !paired) return;
    starting = true;
    notifyListeners();
    var retry = false;
    try {
      final a = api;
      final sid = sessionId ?? (await a.createSession(lang.code, proactive: obstacleCues)).id;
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
      // the laptop may have a new address (another hotspot / Wi-Fi): look for it once before giving up
      retry = e.kind == ApiErrorKind.network && !afterDiscovery && await rediscoverServer();
      if (!retry) {
        announce(switch (e.kind) {
          ApiErrorKind.auth => t('err.auth'),
          ApiErrorKind.network || ApiErrorKind.tls => t('net.serverDown'),
          _ => t('voice.error'),
        }, critical: true);
      }
      if (e.kind == ApiErrorKind.auth) {
        await _forgetToken();
        unawaited(startPairRequest()); // revoked on the laptop: ask the helper to approve this phone again
      }
    } finally {
      starting = false;
      notifyListeners();
    }
    if (retry) await startAssistance(afterDiscovery: true);
  }

  // ------------------------------------------------------------------------ finding the laptop again

  Future<String?>? _discovering;

  /// Looks for the laptop (saved address -> built-in address -> the phone's own Wi-Fi /24 network) and saves the
  /// address that answers. Says "Found the laptop again." only when the address changed. The token is kept.
  /// Returns true when the address changed.
  Future<bool> rediscoverServer() async {
    final d = discovery;
    if (d == null || _disposed) return false;
    final before = server;
    final found = await (_discovering ??= d
        .find(saved: server, fallback: builtInServer)
        .whenComplete(() => _discovering = null));
    if (found == null || found == before || _disposed) return false;
    server = found;
    await store.write('server', found);
    notifyListeners();
    _announcePairing('net.found', const {});
    return true;
  }

  /// "Stop assistance": camera and microphone off, call ended, session ended on the server. Nothing listens
  /// afterwards; it starts again when the app is opened again (or with the Start button).
  Future<void> stopAssistance({String? say, bool quiet = false}) async {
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
    _userPaused = false;
    if (!quiet) announce(say ?? t('live.stopped'), critical: say != null);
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
        if (error == RtcError.auth) unawaited(_forgetToken().then((_) => startPairRequest()));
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
      case ProactiveNotice(:final text):
        unawaited(_notice(text));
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
    // the words themselves decide first (reliable for whole sentences); Whisper's guess only when it is sure
    final target = textLanguage(text) ?? (sure && (heard == 'en' || heard == 'fr') ? heard : null);
    if (target == null || target == lang.code) return;
    await chooseLanguage(langFromCode(target), fromVoice: true); // answers, voice and warnings follow the user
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

  /// "A door-like object may be visible ahead." - an opt-in notice the laptop words in the session language. Same
  /// path as obstacle warnings (vibration, interrupts the app's own speech, never the helper), but never during a
  /// ringing or active call, and the same sentence is not repeated within [noticeRepeatGap].
  Future<void> _notice(String text) async {
    if (!obstacleCues) return;
    final r = rtc;
    if (r != null && r.call.phase != CallPhase.idle) return;
    final now = _clock();
    _noticeSpoken.removeWhere((_, at) => now.difference(at) >= noticeRepeatGap);
    if (_noticeSpoken.containsKey(text)) return;
    _noticeSpoken[text] = now;
    await haptic?.call(Haptic.warning);
    _remember(text);
    _announce.add(Announcement(text, critical: true));
    notifyListeners();
    await speaker.stop();
    await _say(text);
  }

  final Map<String, DateTime> _noticeSpoken = {};

  Future<void> setObstacleCues(bool on) async {
    obstacleCues = on;
    await store.write('obstacleCues', on ? '1' : '0');
    rtc?.setObstacleCues(on);
    _updateSession(proactive: on); // warnings also switch the laptop's proactive notices for this session
    notifyListeners();
  }

  /// Best effort: offline, the next session is created with the current settings anyway.
  void _updateSession({bool? proactive, String? language}) {
    final sid = sessionId;
    if (sid == null || !paired) return;
    unawaited(api.updateSession(sid, proactive: proactive, language: language).catchError((Object _) {}));
  }

  // ------------------------------------------------------------------------ hands-free listening

  /// Listening is on while assistance runs (also while paused: then only "resume" / "stop assistance" count)
  /// and while the voice setup waits for an answer. Never before pairing, never after "stop assistance".
  bool get _mayListen => (assistanceOn || setupListening) && !inCall;

  Future<void> _startListening() async {
    if (_micSub != null || _micStarting || !_mayListen) return;
    _micStarting = true;
    try {
      if (!await mic.hasPermission()) {
        _setVoice(VoicePhase.micDenied);
        announce(t('voice.micDenied'), critical: true);
        return;
      }
      final stream = await mic.start();
      if (!_mayListen) {
        await mic.stop();
        return;
      }
      _vad = Vad(vadConfig);
      _micSub = stream.listen(_onPcm, onError: (_) => unawaited(_micFailed()), onDone: () => _micSub = null);
      _setVoice(
        _speaking
            ? VoicePhase.speaking
            : (_userPaused ? VoicePhase.paused : (_busy ? VoicePhase.thinking : VoicePhase.listening)),
      );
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
    _maybeRepeatSetupQuestion();
    if (_busy || _userPaused) return;
    if (_vad.inSpeech != was) _setVoice(_vad.inSpeech ? VoicePhase.hearing : VoicePhase.listening);
  }

  Future<void> _onUtterance(Uint8List pcm) async {
    if (setupListening) return _onSetupUtterance(pcm);
    if (sessionId == null) return;
    if (_busy) return _commandWhileBusy(pcm);
    _busy = true;
    final seq = ++_utteranceSeq;
    final wasPaused = _userPaused;
    if (!wasPaused) {
      _setVoice(VoicePhase.thinking);
      unawaited(haptic?.call(Haptic.heard));
    }
    try {
      // the spoken language is detected each time: the user may switch between English and French
      final tr = await api.transcribe(wavBytes(pcm, sampleRate: vadConfig.sampleRate), 'auto:${lang.code}');
      if (seq != _utteranceSeq) return;
      final text = tr.text.trim();
      if (tr.noiseOnly || text.isEmpty || isSelfEcho(text, _recentlySaid.map((e) => e.$2), uiLabels: uiLabels)) {
        ignoredNoise++; // background noise, a cough, the app's own voice: stay quiet and keep listening
        return;
      }
      if (_userPaused) {
        // paused: only a wake phrase or "stop assistance" (and the answer to a ringing call) count
        final pc = callRinging ? (parseCallReply(text) ?? parsePausedCommand(text)) : parsePausedCommand(text);
        if (pc == null) {
          ignoredWhilePaused++;
          return;
        }
        lastHeard = text;
        await _command(pc);
        return;
      }
      if (_eraseAskedAt != null) {
        final asked = _eraseAskedAt!;
        _eraseAskedAt = null;
        if (_clock().difference(asked) < eraseConfirmWindow) {
          lastHeard = text;
          final yes = parseYesNo(text);
          if (yes == true) {
            await _eraseByVoice();
            return;
          }
          await _say(t('erase.cancelled')); // "no", or something else: nothing is erased
          if (yes == false) return;
        }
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
      final parse = _userPaused ? parsePausedCommand : parseCommand;
      final cmd = callRinging ? (parseCallReply(text) ?? parse(text)) : parse(text);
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
    // checking starts while the answer is still being spoken, so a long description cannot hide what the user
    // walks towards meanwhile
    final started = _maybeStartGuiding(question, a);
    final st = _guideState;
    await _deliver(a);
    // announced after the answer, unless a check already had to cut in with something new
    if (started && guiding && _guideState == st) await _say(t('guide.started'));
  }

  // ------------------------------------------------------------------------ keep checking the way

  /// True when checking was not running before (the caller announces it).
  bool _maybeStartGuiding(String question, Answer a) {
    final st = a.navState;
    if (st == null || st == 'dark' || st == 'crossing' || !assistanceOn || inCall) return false;
    final already = guiding;
    guiding = true;
    // the re-checks ask about the way ahead, not the original question: a full scene description every few
    // seconds is slow and keeps talking while the user walks
    _guideQuestion = t('guide.question');
    _guideState = st;
    if (!already) _guideStarted = _clock();
    _guideUntil = _clock().add(guideDuration);
    _guideTimer?.cancel();
    _guideTimer = Timer.periodic(guideInterval, (_) => unawaited(_guideTick()));
    notifyListeners();
    return !already;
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
    final now = _clock();
    if (_walking) {
      // still walking: keep checking, within a hard cap
      final cap = _guideStarted.add(guideDuration * guideMaxSpans);
      final next = now.add(guideDuration);
      if (next.isAfter(_guideUntil)) _guideUntil = next.isAfter(cap) ? cap : next;
    }
    if (now.isAfter(_guideUntil)) {
      _stopGuiding(say: t('guide.ended'));
      return;
    }
    // the user's own question comes first; an answer still being spoken does NOT pause the checks, because
    // the user may be walking towards something while it talks
    // (_busy while talking = the answer to the user's question is being spoken; while silent = it is still
    // being heard or prepared)
    if ((_busy && !_speaking && !speaker.speaking) || _guideInFlight) return;
    _guideInFlight = true;
    final seq = _utteranceSeq;
    try {
      final a = await api.ask(sessionId!, _guideQuestion, lang.code, voice: false, guide: true);
      guideChecks++;
      final talking = _speaking || speaker.speaking;
      if (!guiding || seq != _utteranceSeq || (_busy && !talking)) return;
      final st = a.navState;
      if (st == null || st == _guideState) return; // nothing new: stay quiet
      final urgent = st.startsWith('blocked') || st == 'close' || st == 'door_closed';
      if (talking && !urgent) return; // not urgent: said after the current sentence (state not consumed)
      _guideState = st;
      lastAnswer = a;
      if (talking) await stopSpeaking(); // something is in the way: cut the description short
      if (urgent) await haptic?.call(Haptic.warning);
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
        final seq = _utteranceSeq;
        await _say(await whereAmI()); // the GPS part first: it is instant
        final scene = await _sceneSentence();
        if (scene != null && seq == _utteranceSeq) await _say(scene);
      case VoiceCommand.facing:
        _busy = false;
        final h = sensors?.heading;
        await _say(h == null ? t('sense.noCompass') : t('sense.facing', {'dir': CompassMath.cardinal(lang, h)}));
      case VoiceCommand.locationOn:
        _busy = false;
        final ready = await _prepareLocationAloud();
        if (ready != LocationReady.ok) {
          await _say(t(ready == LocationReady.denied ? 'sense.locationDenied' : 'sense.serviceOff'));
        } else {
          await _say(await setLocationSharing(true) ? t('sense.locationOn') : t('sense.locationUnavailable'));
        }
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
      case VoiceCommand.resume:
        _busy = false;
        await resumeListening();
      case VoiceCommand.stopAssistance:
        _busy = false;
        await stopAssistance(say: t('live.stoppedVoice'));
      case VoiceCommand.speakEnglish || VoiceCommand.speakFrench:
        _busy = false;
        await chooseLanguage(c == VoiceCommand.speakFrench ? Lang.fr : Lang.en, fromVoice: true);
        await _say(t('lang.switched')); // confirmed in the new language
      case VoiceCommand.slower || VoiceCommand.faster:
        _busy = false;
        await _changeRate(c == VoiceCommand.faster);
      case VoiceCommand.erase:
        _busy = false;
        _eraseAskedAt = _clock();
        await _say(t('erase.ask'));
      case VoiceCommand.status:
        _busy = false;
        await _say(statusSentence());
    }
  }

  static const minRate = 0.3, maxRate = 0.8, rateStep = 0.1;

  Future<void> _changeRate(bool faster) async {
    final next = double.parse((speechRate + (faster ? rateStep : -rateStep)).toStringAsFixed(2));
    if (faster ? speechRate >= maxRate - 0.001 : speechRate <= minRate + 0.001) {
      await _say(t(faster ? 'rate.fastest' : 'rate.slowest'));
      return;
    }
    await setSpeechRate(next.clamp(minRate, maxRate).toDouble());
    await _say(t(faster ? 'rate.faster' : 'rate.slower')); // said at the new speed
  }

  /// "Status": one sentence - connection, listening, obstacle warnings, call, language.
  String statusSentence() {
    final r = rtc;
    final conn = switch (r?.state) {
      RtcState.live => 'status.say.conn.live',
      RtcState.connecting || RtcState.reconnecting || RtcState.idle => 'status.say.conn.reconnecting',
      _ => 'status.say.conn.off',
    };
    final listen = inCall
        ? 'status.say.listen.call'
        : _userPaused
        ? 'status.say.listen.paused'
        : voice == VoicePhase.micDenied
        ? 'status.say.listen.micDenied'
        : micOn
        ? 'status.say.listen.on'
        : 'status.say.listen.off';
    final call = r == null
        ? 'status.say.call.none'
        : switch (r.call.phase) {
            CallPhase.active => 'status.say.call.active',
            CallPhase.ringing => r.call.initiator == 'operator' ? 'status.say.call.ringing' : 'status.say.call.calling',
            _ => 'status.say.call.none',
          };
    return t('status.say', {
      'conn': t(conn),
      'listen': t(listen),
      'warnings': t(obstacleCues ? 'common.on' : 'common.off'),
      'call': t(call),
    });
  }

  /// "Erase my session" -> "yes": erase, say what was deleted, and (if assistance was on) start a new session so
  /// the user is not left without a voice.
  Future<void> _eraseByVoice() async {
    final wasOn = assistanceOn;
    await eraseSession(quietStop: true);
    if (wasOn && !_disposed) await startAssistance();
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
        _walking = walking;
        rtc?.sendInfo({'type': 'motion', 'walking': walking, 'turning': turning});
      case LocationUpdate(:final fix):
        if (locationSharing) {
          rtc?.sendInfo({'type': 'location', ...fix.toJson(), 'heading': sensors?.heading});
        }
      case TiltHint(:final kind):
        final now = _clock();
        if (now.difference(_lastTiltHint) < const Duration(seconds: 60) ||
            _speaking ||
            _busy ||
            inCall ||
            _userPaused) {
          return;
        }
        _lastTiltHint = now;
        announce(t(kind == 'down' ? 'sense.tiltDown' : 'sense.tiltUp'));
      case FloorChange(:final floors, :final byStairs):
        final n = floors.abs();
        final key = floors > 0 ? 'sense.floorUp' : 'sense.floorDown';
        announce(t(key, {'n': n, 'how': t(byStairs ? 'sense.byStairs' : 'sense.byLift')}));
    }
  }

  /// When the phone's Location switch is off, say so BEFORE Android's "Turn on location?" dialog appears, so a
  /// user who cannot see the screen knows what the dialog is (TalkBack reads its single button).
  Future<LocationReady> _prepareLocationAloud() async {
    final s = sensors;
    if (s == null) return LocationReady.serviceOff;
    final now = await s.prepareLocation(request: false);
    if (now != LocationReady.serviceOff) return now == LocationReady.ok ? now : await s.prepareLocation();
    await _say(t('sense.serviceAsk'));
    return s.prepareLocation();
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
    // the phone's own Location switch may be off even though the app is allowed: ask to turn it on, aloud
    final ready = await _prepareLocationAloud();
    if (ready == LocationReady.serviceOff) return t('sense.serviceOff');
    if (ready == LocationReady.denied) return t('sense.locationDenied');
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

  /// For "where am I": ONE short sentence of what the camera sees now (asked to the laptop). Null when not live,
  /// when the laptop is not sure, or on any error (then only the GPS part was said).
  Future<String?> _sceneSentence() async {
    final sid = sessionId;
    if (sid == null || !assistanceOn) return null;
    try {
      final a = await api.ask(sid, t('sense.describeQuestion'), lang.code, voice: true);
      if (a.abstained) return null;
      final text = a.spokenText.trim();
      if (text.isEmpty) return null;
      final m = RegExp(r'^.*?[.!?](\s|$)').firstMatch(text);
      return (m?.group(0) ?? text).trim();
    } on ApiException {
      return null;
    }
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

  /// Pause: the app stops answering, but the microphone stays on for "resume" (and "stop assistance"), so a blind
  /// user never has to find the screen to get the voice back. The pause message says so.
  Future<void> pauseListening() async {
    _stopGuiding();
    _userPaused = true;
    _busy = false;
    _eraseAskedAt = null;
    _setVoice(VoicePhase.paused);
    announce(t('voice.paused'), critical: true);
    if (!micOn) unawaited(_startListening());
  }

  Future<void> resumeListening() async {
    _userPaused = false;
    await _startListening();
    if (micOn) {
      if (voice == VoicePhase.paused || voice == VoicePhase.micDenied || voice == VoicePhase.off) {
        _setVoice(VoicePhase.listening);
      }
      announce(t('voice.resumed'), critical: true);
    }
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
  Future<String> eraseSession({bool quietStop = false}) async {
    final sid = sessionId ?? lastSessionId;
    if (sid == null) {
      announce(t('privacy.eraseNone'), critical: true);
      return t('privacy.eraseNone');
    }
    if (sessionId != null) await stopAssistance(quiet: quietStop);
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
        announce(t('privacy.eraseNone'), critical: true);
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

  /// Late async work (a reply, the microphone closing) may finish after dispose: then nothing is notified.
  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _setupRunning = false;
    stopPairRequest();
    _guideTimer?.cancel();
    _thinkingCue?.cancel();
    _obstacleClear?.cancel();
    unawaited(_stopListening());
    unawaited(_teardownRtc(rtc));
    _announce.close();
    super.dispose();
  }
}
