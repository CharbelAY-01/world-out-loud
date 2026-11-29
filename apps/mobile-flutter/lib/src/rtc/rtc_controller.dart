/// WebRTC session logic for the phone (port of apps/mobile-pwa/src/lib/rtcClient.ts), independent of
/// flutter_webrtc so it can be unit-tested with fakes.
///
/// Protocol (server: backend/app/api/routes_rtc.py): WSS `/api/v1/rtc/signal`; first message
/// `{token, session_id}`; server replies `ready`; the PHONE always offers (video track + an audio transceiver
/// WITHOUT a microphone); server answers; trickle ICE phone -> server. Human call: `call_request`,
/// `call_accept`, `call_decline`, `call_end`, `mute`; server pushes `call_state`. Consent: the call microphone
/// is opened only after this user's own request/accept AND the server says the call is active.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';

// ---------------------------------------------------------------------------------------------- interfaces

abstract class SignalChannel {
  Stream<String> get messages;
  void send(String data);
  Future<void> close([int? code, String? reason]);

  /// Close code from the server once [messages] is done (null if unknown).
  int? get closeCode;
}

typedef ChannelFactory = Future<SignalChannel> Function(Uri uri);

abstract class PeerHandle {
  set onCandidate(void Function(Map<String, dynamic> candidate)? f);
  set onConnectionState(void Function(String state)? f);
  Future<String> createOffer();
  Future<void> setAnswer(String sdp);

  /// Attach / detach the call microphone on the audio transceiver (replaceTrack, no renegotiation).
  Future<bool> attachCallMic();
  Future<void> detachCallMic();
  void setCallMicEnabled(bool enabled);

  /// Helper's voice: audible only while a call is active (packets still in flight after hang-up are muted).
  void setRemoteAudioEnabled(bool enabled);

  /// Lower the helper's voice while the app itself speaks (0..1).
  void setRemoteVolume(double volume);
  Future<void> close();
}

abstract class MediaEngine {
  /// Back camera, video only (ambient sound is never streamed). Throws [CameraError].
  Future<void> openCamera();
  Future<void> closeCamera();
  bool get cameraOn;
  Future<PeerHandle> createPeer(List<Map<String, dynamic>> iceServers);

  /// Route call audio to the loudspeaker while a call is active.
  Future<void> setSpeakerphone(bool on);
}

class CameraError implements Exception {
  CameraError(this.kind);
  final String kind; // denied | not-found | in-use | unknown
}

// ---------------------------------------------------------------------------------------------- state

enum RtcState { idle, connecting, live, reconnecting, failed, stopped }

enum RtcError { auth, forbidden, sessionMissing, sessionEnded, busy, unreachable, camera, replaced }

enum CallPhase { idle, ringing, active }

enum CallMic { off, starting, on, muted, denied }

@immutable
class CallInfo {
  const CallInfo({this.phase = CallPhase.idle, this.initiator, this.lastEndReason, this.operatorName = 'your helper'});
  final CallPhase phase;
  final String? initiator; // phone | operator
  final String? lastEndReason;
  final String operatorName;

  CallInfo copyWith({CallPhase? phase, String? initiator, String? lastEndReason, String? operatorName}) => CallInfo(
    phase: phase ?? this.phase,
    initiator: initiator ?? this.initiator,
    lastEndReason: lastEndReason ?? this.lastEndReason,
    operatorName: operatorName ?? this.operatorName,
  );
}

/// Events the UI turns into announcements / dialogs.
sealed class RtcEvent {}

class Connected extends RtcEvent {
  Connected(this.first);
  final bool first;
}

class Reconnecting extends RtcEvent {
  Reconnecting(this.attempt, this.max);
  final int attempt, max;
}

class Failed extends RtcEvent {
  Failed(this.error);
  final RtcError error;
}

class CallChanged extends RtcEvent {
  CallChanged(this.prev, this.next);
  final CallInfo prev, next;
}

class CallErrorEvent extends RtcEvent {
  CallErrorEvent(this.code); // no-helper | not-allowed | offline
  final String code;
}

class CallMicDenied extends RtcEvent {}

/// The laptop saw the image expand quickly (looming): something may be close. An attention cue only.
class ObstacleWarning extends RtcEvent {
  ObstacleWarning(this.position, this.ttcS, {this.text, this.level = 1});
  final String position; // left | ahead | right
  final double? ttcS;

  /// Spoken warning composed by the laptop in the user's language (names the obstacle, suggests a side).
  final String? text;
  final int level; // 1 careful, 2 stop
}

/// An opt-in proactive notice from the laptop ("A door-like object may be visible..."), already worded in the
/// session language and throttled by the laptop. Delivered only while obstacle warnings are on.
class ProactiveNotice extends RtcEvent {
  ProactiveNotice(this.text, {this.kind});
  final String text;
  final String? kind; // door | stairs | text
}

/// "end call" / "mute" / "unmute" spoken during a call, recognised by the laptop from the call audio.
class CallVoiceCommand extends RtcEvent {
  CallVoiceCommand(this.command);
  final String command;
}

const Map<int, RtcError> fatalCloseCodes = {
  4401: RtcError.auth,
  4403: RtcError.forbidden,
  4404: RtcError.sessionMissing,
  4409: RtcError.sessionEnded,
  4429: RtcError.busy,
};

/// Exponential back-off 1 s, 2 s, 4 s … capped at 15 s, ±20 % jitter.
Duration backoffDelay(int attempt, {Random? random}) {
  final base = min(15000, 1000 * pow(2, attempt).toInt());
  final j = (random ?? Random()).nextDouble() * 0.4 - 0.2;
  return Duration(milliseconds: (base * (1 + j)).round());
}

// ---------------------------------------------------------------------------------------------- controller

class RtcController extends ChangeNotifier {
  RtcController({
    required this.signalUri,
    required this.token,
    required this.sessionId,
    required this.media,
    required this.channelFactory,
    this.maxAttempts = 8,
    this.heartbeat = const Duration(seconds: 10),
    this.connectTimeout = const Duration(seconds: 20),
    this.disconnectGrace = const Duration(seconds: 4),
    Random? random,
  }) : _random = random ?? Random();

  final Uri signalUri;
  final String token;
  final String sessionId;
  final MediaEngine media;
  final ChannelFactory channelFactory;
  final int maxAttempts;
  final Duration heartbeat, connectTimeout, disconnectGrace;
  final Random _random;

  final _events = StreamController<RtcEvent>.broadcast();
  Stream<RtcEvent> get events => _events.stream;

  RtcState state = RtcState.idle;
  RtcError? error;
  int attempt = 0;
  int operatorsOnline = 0;
  bool everConnected = false;
  CallInfo call = const CallInfo();
  CallMic callMic = CallMic.off;
  String peerState = 'new';

  SignalChannel? _ch;
  StreamSubscription<String>? _sub;
  PeerHandle? _pc;
  List<Map<String, dynamic>> _ice = const [];
  bool _stopped = false;
  bool _callConsented = false;
  bool _userMuted = false;
  bool _obstacleCues = false;
  bool _signalingOpen = false;
  Timer? _retry, _ping, _connectTimer, _disconnectTimer, _readyTimer;
  DateTime _lastPong = DateTime.now();

  bool get callConsented => _callConsented;
  bool get obstacleCues => _obstacleCues;

  /// Awaited just before the call microphone is opened: the hands-free listener releases the microphone
  /// (Android cannot reliably give it to two recorders at once).
  Future<void> Function()? beforeCallMic;

  /// Opt-in obstacle cues (sent again after every reconnect, because the server forgets it with the socket).
  /// Language of the laptop-composed obstacle warnings ("en" / "fr").
  String obstacleLang = 'en';

  void setObstacleCues(bool on) {
    _obstacleCues = on;
    if (_signalingOpen) _sendJson({'type': 'obstacle_cues', 'enabled': on, 'lang': obstacleLang});
  }

  void _set(void Function() f) {
    f();
    notifyListeners();
  }

  void _emit(RtcEvent e) {
    if (!_events.isClosed) _events.add(e);
  }

  // -------------------------------------------------------------------------------------------- lifecycle

  /// "Start assistance": camera first (needs the user's tap; permission prompt), then signaling.
  Future<void> start() async {
    _stopped = false;
    _set(() {
      state = RtcState.connecting;
      error = null;
      attempt = 0;
    });
    try {
      await media.openCamera();
    } on CameraError {
      return _fail(RtcError.camera);
    }
    await _connect();
  }

  /// "Stop assistance": ends any call, releases camera + microphone, closes the socket. No retries afterwards.
  Future<void> stop() async {
    _stopped = true;
    if (call.phase != CallPhase.idle) _sendJson({'type': 'call_end'});
    _clearTimers();
    await _releaseCallMic();
    await _closePc();
    await _sub?.cancel();
    _sub = null;
    final ch = _ch;
    _ch = null;
    await ch?.close(1000, 'stopped');
    await media.closeCamera();
    await media.setSpeakerphone(false);
    _set(() {
      state = RtcState.stopped;
      _signalingOpen = false;
      call = call.copyWith(phase: CallPhase.idle);
    });
  }

  @override
  void dispose() {
    unawaited(stop());
    _events.close();
    super.dispose();
  }

  Future<void> _connect() async {
    if (_stopped) return;
    SignalChannel ch;
    try {
      ch = await channelFactory(signalUri);
    } catch (_) {
      return _scheduleRetry();
    }
    if (_stopped) {
      await ch.close();
      return;
    }
    _ch = ch;
    ch.send(jsonEncode({'token': token, 'session_id': sessionId}));
    _sub = ch.messages.listen(
      (raw) => unawaited(_onMessage(ch, raw)),
      onDone: () => _onClosed(ch),
      onError: (_) => _onClosed(ch),
      cancelOnError: true,
    );
    // no "ready" from the laptop in time: close this socket, which schedules the next attempt
    _readyTimer?.cancel();
    _readyTimer = Timer(connectTimeout, () {
      if (_ch == ch && !_signalingOpen && !_stopped) unawaited(ch.close(4000, 'no ready'));
    });
  }

  void _onClosed(SignalChannel ch) {
    if (_ch != ch) return;
    _ch = null;
    _signalingOpen = false;
    _ping?.cancel();
    unawaited(_closePc());
    _dropCall('phone_disconnected');
    if (_stopped) return;
    final fatal = fatalCloseCodes[ch.closeCode];
    if (fatal != null) {
      unawaited(_fail(fatal));
      return;
    }
    _scheduleRetry();
  }

  Future<void> _fail(RtcError e) async {
    _stopped = true;
    _clearTimers();
    await _releaseCallMic();
    await _closePc();
    await media.closeCamera();
    _set(() {
      state = RtcState.failed;
      error = e;
    });
    _emit(Failed(e));
  }

  void _scheduleRetry() {
    if (_stopped) return;
    _retry?.cancel();
    final next = attempt + 1;
    if (next > maxAttempts) {
      unawaited(_fail(RtcError.unreachable));
      return;
    }
    _set(() {
      attempt = next;
      state = RtcState.reconnecting;
    });
    _emit(Reconnecting(next, maxAttempts));
    _retry = Timer(backoffDelay(next - 1, random: _random), () {
      if (_stopped) return;
      unawaited(_freshSignaling());
    });
  }

  /// Every retry starts from a NEW signaling socket. After a network change (seen on a real phone: Android
  /// brought up mobile data next to the Wi-Fi) the old socket can stay half-open: an offer sent on it never
  /// reaches the laptop, while new connections work. Reusing it left the app stuck in "reconnecting".
  Future<void> _freshSignaling() async {
    if (_stopped) return;
    final old = _ch;
    if (old != null) {
      _ch = null;
      _signalingOpen = false;
      _ping?.cancel();
      _readyTimer?.cancel();
      await _sub?.cancel();
      _sub = null;
      _dropCall('phone_disconnected');
      unawaited(old.close(4000, 'reconnect'));
    }
    await _closePc();
    await _connect();
  }

  void _clearTimers() {
    for (final t in [_retry, _ping, _connectTimer, _disconnectTimer, _readyTimer]) {
      t?.cancel();
    }
  }

  /// Location / motion / capabilities / emergency messages to the laptop (false if not connected).
  bool sendInfo(Map<String, dynamic> m) => _sendJson(m);

  bool _sendJson(Map<String, dynamic> m) {
    final ch = _ch;
    if (ch == null || !_signalingOpen) return false;
    ch.send(jsonEncode(m));
    return true;
  }

  // -------------------------------------------------------------------------------------------- signaling

  Future<void> _onMessage(SignalChannel ch, String raw) async {
    if (_ch != ch) return;
    Map<String, dynamic> d;
    try {
      final v = jsonDecode(raw);
      if (v is! Map<String, dynamic>) return;
      d = v;
    } catch (_) {
      return;
    }
    switch (d['type']) {
      case 'ready':
        _ice = [
          for (final s in (d['ice_servers'] as List? ?? const []))
            if (s is Map && (s['urls'] is String || s['urls'] is List)) {'urls': s['urls']},
        ];
        final name = d['operator_name'] is String && (d['operator_name'] as String).isNotEmpty
            ? d['operator_name'] as String
            : call.operatorName;
        _signalingOpen = true;
        _readyTimer?.cancel();
        _set(() => call = call.copyWith(operatorName: name));
        if (d['call'] is Map) _updateCall(Map<String, dynamic>.from(d['call'] as Map));
        _lastPong = DateTime.now();
        _startHeartbeat();
        if (_obstacleCues) _sendJson({'type': 'obstacle_cues', 'enabled': true, 'lang': obstacleLang});
        await _negotiate();
      case 'answer':
        final pc = _pc;
        final sdp = d['sdp'];
        if (pc == null || sdp is! String) return;
        try {
          await pc.setAnswer(sdp);
        } catch (_) {
          if (_pc == pc) _restart();
        }
      case 'call_state':
        _updateCall(d);
      case 'presence':
        _set(() => operatorsOnline = max(0, (d['operators'] as num?)?.toInt() ?? 0));
      case 'pong':
        _lastPong = DateTime.now();
      case 'obstacle':
        final pos = d['position'];
        final ttc = d['ttc_s'];
        if (_obstacleCues && pos is String) {
          _emit(
            ObstacleWarning(
              pos,
              ttc is num ? ttc.toDouble() : null,
              text: d['text'] is String ? d['text'] as String : null,
              level: d['level'] is num ? (d['level'] as num).toInt() : 1,
            ),
          );
        }
      case 'notice':
        final text = d['text'];
        if (_obstacleCues && text is String && text.trim().isNotEmpty) {
          _emit(ProactiveNotice(text.trim(), kind: d['kind'] is String ? d['kind'] as String : null));
        }
      case 'call_command':
        final cmd = d['command'];
        if (cmd == 'mute' || cmd == 'unmute') {
          _userMuted = cmd == 'mute';
          if (callMic != CallMic.off && callMic != CallMic.denied && callMic != CallMic.starting) {
            _set(() => callMic = _userMuted ? CallMic.muted : CallMic.on);
          }
        }
        if (cmd is String) _emit(CallVoiceCommand(cmd));
      case 'error':
        if (d['code'] == 'call_not_allowed') {
          final msg = '${d['message'] ?? ''}';
          if (call.phase == CallPhase.idle) _callConsented = false;
          _emit(CallErrorEvent(RegExp('no helper', caseSensitive: false).hasMatch(msg) ? 'no-helper' : 'not-allowed'));
        } else if (d['code'] == 'bad_sdp') {
          _restart();
        }
      case 'closed':
        final r = '${d['reason'] ?? ''}';
        if (r == 'session_ended' || r == 'session_erased') {
          await _fail(RtcError.sessionEnded);
        } else if (r == 'replaced') {
          await _fail(RtcError.replaced);
        } else {
          await ch.close(4000, 'server closed room'); // e.g. server restart: reconnect
        }
      default:
        break; // informational
    }
  }

  void _startHeartbeat() {
    _ping?.cancel();
    _ping = Timer.periodic(heartbeat, (_) {
      if (DateTime.now().difference(_lastPong) > heartbeat * 3) {
        unawaited(_ch?.close(4000, 'heartbeat timeout'));
        return;
      }
      _sendJson({'type': 'ping', 't': DateTime.now().millisecondsSinceEpoch});
    });
  }

  Future<void> _negotiate() async {
    if (_stopped) return;
    if (!media.cameraOn) {
      // never give up silently (that left the app stuck in "reconnecting"): reopen the camera or fail clearly
      try {
        await media.openCamera();
      } on CameraError {
        return _fail(RtcError.camera);
      }
      if (_stopped) return;
    }
    await _closePc();
    PeerHandle pc;
    try {
      pc = await media.createPeer(_ice);
    } catch (_) {
      return _scheduleRetry();
    }
    _pc = pc;
    pc.setRemoteAudioEnabled(call.phase == CallPhase.active);
    pc.onCandidate = (c) {
      if (_pc == pc) _sendJson({'type': 'candidate', 'candidate': c});
    };
    pc.onConnectionState = (s) => _onPeerState(pc, s);
    try {
      final sdp = await pc.createOffer();
      if (_pc != pc) return;
      _sendJson({'type': 'offer', 'sdp': sdp});
    } catch (_) {
      if (_pc == pc) _restart();
      return;
    }
    _connectTimer?.cancel();
    _connectTimer = Timer(connectTimeout, () {
      if (_pc == pc && peerState != 'connected') _restart();
    });
  }

  void _onPeerState(PeerHandle pc, String s) {
    if (_pc != pc) return;
    _set(() => peerState = s);
    if (s == 'connected') {
      _connectTimer?.cancel();
      _disconnectTimer?.cancel();
      final first = !everConnected;
      _set(() {
        state = RtcState.live;
        everConnected = true;
        attempt = 0;
        error = null;
      });
      // WebRTC puts Android in call mode (earpiece routing); keep everything on the loudspeaker
      unawaited(media.setSpeakerphone(true));
      if (call.phase == CallPhase.active && _callConsented) unawaited(_openCallMic());
      _emit(Connected(first));
    } else if (s == 'disconnected') {
      _disconnectTimer?.cancel();
      _disconnectTimer = Timer(disconnectGrace, () {
        if (_pc == pc && peerState != 'connected') _restart();
      });
    } else if (s == 'failed') {
      _restart();
    }
  }

  void _restart() {
    if (_stopped) return;
    unawaited(_releaseCallMic(resetMute: false));
    unawaited(_closePc());
    _scheduleRetry();
  }

  Future<void> _closePc() async {
    final pc = _pc;
    _pc = null;
    _connectTimer?.cancel();
    _disconnectTimer?.cancel();
    if (pc != null) {
      try {
        await pc.detachCallMic(); // never leave the microphone open on a closed connection
        await pc.close();
      } catch (_) {}
      if (callMic != CallMic.off && callMic != CallMic.denied) _set(() => callMic = CallMic.off);
    }
  }

  // -------------------------------------------------------------------------------------------- human call

  void _updateCall(Map<String, dynamic> d) {
    final prev = call;
    final phase = switch (d['state']) {
      'ringing' => CallPhase.ringing,
      'active' => CallPhase.active,
      _ => CallPhase.idle,
    };
    final initiator = d['initiator'] == 'phone' || d['initiator'] == 'operator' ? d['initiator'] as String : null;
    var next = CallInfo(
      phase: phase,
      // keep the initiator of a call that just ended so the UI can explain "your helper did not answer"
      initiator: phase == CallPhase.idle && prev.phase != CallPhase.idle ? prev.initiator : initiator,
      lastEndReason: d['last_end_reason'] is String ? d['last_end_reason'] as String : null,
      operatorName: d['operator_name'] is String && (d['operator_name'] as String).isNotEmpty
          ? d['operator_name'] as String
          : prev.operatorName,
    );
    _set(() => call = next);
    _pc?.setRemoteAudioEnabled(phase == CallPhase.active);
    // loudspeaker for the whole session (spoken answers AND calls), never the earpiece
    if (!_stopped) unawaited(media.setSpeakerphone(true));
    if (phase == CallPhase.active && _callConsented) unawaited(_openCallMic());
    if (phase == CallPhase.idle) {
      _callConsented = false;
      unawaited(_releaseCallMic());
    }
    if (prev.phase != next.phase) _emit(CallChanged(prev, next));
  }

  void _dropCall(String reason) {
    final prev = call;
    _callConsented = false;
    unawaited(_releaseCallMic());
    if (prev.phase == CallPhase.idle) return;
    final next = prev.copyWith(phase: CallPhase.idle, lastEndReason: reason);
    _set(() => call = next);
    _emit(CallChanged(prev, next));
  }

  /// "Speak to a person": the user's own request is their consent for the call microphone.
  bool requestCall() {
    if (call.phase != CallPhase.idle) return false;
    _callConsented = true;
    if (!_sendJson({'type': 'call_request'})) {
      _callConsented = false;
      _emit(CallErrorEvent('offline'));
      return false;
    }
    return true;
  }

  /// Accept an incoming call (affirmative user action = consent for the microphone).
  bool acceptCall() {
    if (call.phase != CallPhase.ringing || call.initiator != 'operator') return false;
    _callConsented = true;
    return _sendJson({'type': 'call_accept'});
  }

  bool declineCall() {
    _callConsented = false;
    return _sendJson({'type': 'call_decline'});
  }

  /// End (or cancel a ringing request). The microphone is released locally at once.
  bool endCall() {
    _callConsented = false;
    unawaited(_releaseCallMic());
    return _sendJson({'type': 'call_end'});
  }

  void setCallMuted(bool muted) {
    _userMuted = muted;
    _applyMic();
  }

  /// Duck the helper's voice while the app speaks an answer or status.
  void duckHelper(bool ducked) => _pc?.setRemoteVolume(ducked ? 0.25 : 1.0);

  bool get userMuted => _userMuted;

  void _applyMic() {
    final off = _userMuted;
    // muting is done by the laptop (it stops passing the voice to the helper) so that the user can still say
    // "unmute": the track stays live; nothing is recorded either way
    _pc?.setCallMicEnabled(true);
    if (callMic != CallMic.off && callMic != CallMic.denied && callMic != CallMic.starting) {
      _set(() => callMic = _userMuted ? CallMic.muted : CallMic.on);
    }
    if (call.phase == CallPhase.active) _sendJson({'type': 'mute', 'muted': off});
  }

  Future<void> _openCallMic() async {
    final pc = _pc;
    if (pc == null || callMic == CallMic.starting || callMic == CallMic.on || callMic == CallMic.muted) return;
    _set(() => callMic = CallMic.starting);
    final hook = beforeCallMic;
    if (hook != null) {
      try {
        await hook();
      } catch (_) {}
    }
    final ok = await pc.attachCallMic();
    // the call may have ended (or the user declined/stopped) while the permission prompt was open
    if (_stopped || call.phase != CallPhase.active || !_callConsented || _pc != pc) {
      await pc.detachCallMic();
      _set(() => callMic = CallMic.off);
      return;
    }
    if (!ok) {
      _set(() => callMic = CallMic.denied);
      _emit(CallMicDenied());
      return;
    }
    _set(() => callMic = CallMic.on);
    _applyMic();
  }

  Future<void> _releaseCallMic({bool resetMute = true}) async {
    final pc = _pc;
    if (pc != null) await pc.detachCallMic();
    if (resetMute) {
      _userMuted = false;
    }
    if (callMic != CallMic.off) _set(() => callMic = CallMic.off);
  }
}
