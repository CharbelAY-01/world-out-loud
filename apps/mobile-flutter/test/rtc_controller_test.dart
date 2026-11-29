import 'dart:async';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:world_out_loud/src/rtc/rtc_controller.dart';

import 'fakes.dart';

void main() {
  late FakeMedia media;
  late FakeChannel ch;
  late RtcController c;
  late List<RtcEvent> events;

  setUp(() {
    media = FakeMedia();
    ch = FakeChannel();
    c = RtcController(
      signalUri: Uri.parse('wss://192.168.1.20:8443/api/v1/rtc/signal'),
      token: 'device-token',
      sessionId: 's1',
      media: media,
      channelFactory: (_) async => ch,
    );
    events = [];
    c.events.listen(events.add);
  });

  tearDown(() async {
    await c.stop();
  });

  Future<void> connect({Map<String, dynamic>? call}) async {
    await c.start();
    await pump();
    await ch.receive(ready(call: call));
    media.peer.state!('connected');
    await pump();
  }

  test('authenticates in the first message, then offers video with NO microphone attached', () async {
    await c.start();
    await pump();
    expect(media.camera, isTrue);
    expect(ch.sent.first, {'token': 'device-token', 'session_id': 's1'});
    await ch.receive(ready());
    expect(ch.ofType('offer'), hasLength(1));
    expect(ch.ofType('offer').single['sdp'], contains('m=video'));
    media.peer.cand!({
      'candidate': 'candidate:1 1 udp 1 192.168.1.5 50000 typ host',
      'sdpMid': '0',
      'sdpMLineIndex': 0,
    });
    expect(ch.ofType('candidate').single['candidate']['sdpMid'], '0');
    await ch.receive({'type': 'answer', 'sdp': 'v=0 answer'});
    expect(media.peer.answer, 'v=0 answer');
    media.peer.state!('connected');
    await pump();
    expect(c.state, RtcState.live);
    expect(events.whereType<Connected>().single.first, isTrue);
    expect(media.peer.micAttached, isFalse);
    expect(media.peer.remoteEnabled, isFalse, reason: 'helper audio muted outside a call');
    expect(media.speaker, isTrue, reason: 'spoken answers on the loudspeaker, not the earpiece');
    await c.stop();
    expect(media.speaker, isFalse, reason: 'audio route restored when assistance stops');
  });

  test('incoming call: no microphone while ringing; mic only after Accept AND server says active', () async {
    await connect();
    await ch.receive(callState('ringing', 'operator'));
    expect(c.call.phase, CallPhase.ringing);
    expect(media.peer.attachCalls, 0);
    expect(c.acceptCall(), isTrue);
    expect(ch.ofType('call_accept'), hasLength(1));
    await pump();
    expect(media.peer.attachCalls, 0, reason: 'not yet active on the server');
    await ch.receive(callState('active', 'operator'));
    expect(media.peer.micAttached, isTrue);
    expect(c.callMic, CallMic.on);
    expect(media.peer.remoteEnabled, isTrue);
    expect(media.speaker, isTrue, reason: 'call audio on the loudspeaker');
    // mute
    c.setCallMuted(true);
    expect(media.peer.micEnabled, isTrue, reason: 'muted by the laptop so "unmute" can still be heard');
    expect(ch.ofType('mute').last, {'type': 'mute', 'muted': true});
    // hang up -> mic released at once, helper audio muted locally
    c.endCall();
    await pump();
    expect(media.peer.micAttached, isFalse);
    await ch.receive(callState('idle', null, 'hangup:phone'));
    expect(media.peer.remoteEnabled, isFalse);
    expect(c.callMic, CallMic.off);
  });

  test('a call that becomes active WITHOUT this user accepting never opens the microphone', () async {
    await connect();
    await ch.receive(callState('ringing', 'operator'));
    await ch.receive(callState('active', 'operator'));
    expect(media.peer.attachCalls, 0);
    expect(c.callMic, CallMic.off);
  });

  test('decline sends call_decline and opens no microphone', () async {
    await connect();
    await ch.receive(callState('ringing', 'operator'));
    c.declineCall();
    expect(ch.ofType('call_decline'), hasLength(1));
    await ch.receive(callState('idle', null, 'declined'));
    expect(media.peer.attachCalls, 0);
    expect(events.whereType<CallChanged>().last.next.phase, CallPhase.idle);
  });

  test('phone-initiated call: the request is consent; "no helper online" is reported', () async {
    await connect();
    expect(c.requestCall(), isTrue);
    expect(ch.ofType('call_request'), hasLength(1));
    await ch.receive({'type': 'error', 'code': 'call_not_allowed', 'message': 'no helper is online'});
    expect(events.whereType<CallErrorEvent>().single.code, 'no-helper');
    expect(c.callConsented, isFalse);
  });

  test('microphone denied during a call: listen-only, reported', () async {
    await connect();
    c.requestCall();
    media.peer.grantMic = false;
    await ch.receive(callState('active', 'phone'));
    expect(c.callMic, CallMic.denied);
    expect(events.whereType<CallMicDenied>(), hasLength(1));
    expect(media.peer.remoteEnabled, isTrue);
  });

  test('the hands-free listener releases the microphone BEFORE the call mic opens', () async {
    await connect();
    final order = <String>[];
    c.beforeCallMic = () async => order.add('listener released (call mic attached: ${media.peer.micAttached})');
    c.requestCall();
    await ch.receive(callState('active', 'phone'));
    expect(order, ['listener released (call mic attached: false)']);
    expect(media.peer.micAttached, isTrue);
  });

  test('obstacle cues: opt-in sent to the server, re-sent after reconnect, warnings only while opted in', () async {
    await connect();
    expect(ch.ofType('obstacle_cues'), isEmpty, reason: 'OFF by default');
    c.setObstacleCues(true);
    expect(ch.ofType('obstacle_cues').last, {'type': 'obstacle_cues', 'enabled': true, 'lang': 'en'});
    await ch.receive({'type': 'obstacle', 'position': 'ahead', 'ttc_s': 1.4});
    final w = events.whereType<ObstacleWarning>().single;
    expect((w.position, w.ttcS), ('ahead', 1.4));
    c.setObstacleCues(false);
    await ch.receive({'type': 'obstacle', 'position': 'left', 'ttc_s': 1.0});
    expect(events.whereType<ObstacleWarning>(), hasLength(1), reason: 'ignored once switched off');
    // a fresh signaling socket (reconnect) gets the opt-in again
    c.setObstacleCues(true);
    final before = ch.ofType('obstacle_cues').length;
    await ch.receive(ready());
    expect(ch.ofType('obstacle_cues').length, before + 1);
  });

  test('fatal close codes stop retrying with a clear error', () async {
    await connect();
    await ch.serverClose(4401);
    expect(c.state, RtcState.failed);
    expect(c.error, RtcError.auth);
    expect(events.whereType<Failed>().single.error, RtcError.auth);
    expect(media.camera, isFalse, reason: 'camera released');
  });

  test('a non-fatal drop schedules a reconnect and ends a call in progress', () async {
    await connect();
    c.requestCall();
    await ch.receive(callState('active', 'phone'));
    await ch.serverClose(1006);
    expect(c.state, RtcState.reconnecting);
    expect(events.whereType<Reconnecting>().single.attempt, 1);
    expect(c.call.phase, CallPhase.idle);
    expect(c.call.lastEndReason, 'phone_disconnected');
    expect(media.peer.micAttached, isFalse);
  });

  test('session erased on the server: stop, no reconnect', () async {
    await connect();
    await ch.receive({'type': 'closed', 'reason': 'session_erased'});
    expect(c.state, RtcState.failed);
    expect(c.error, RtcError.sessionEnded);
  });

  test('camera permission denied: fails truthfully, no signaling', () async {
    media.failCamera = true;
    await c.start();
    expect(c.error, RtcError.camera);
    expect(ch.sent, isEmpty);
  });

  test('stop(): ends an active call, releases camera and microphone, closes the socket', () async {
    await connect();
    c.requestCall();
    await ch.receive(callState('active', 'phone'));
    await c.stop();
    expect(ch.ofType('call_end'), hasLength(1));
    expect(media.peer.micAttached, isFalse);
    expect(media.camera, isFalse);
    expect(ch.closed, isTrue);
    expect(c.state, RtcState.stopped);
  });

  group('recovery after a network change (real-phone bug: stuck in "reconnecting")', () {
    late List<FakeChannel> sockets;
    late RtcController r;

    setUp(() {
      sockets = [];
      r = RtcController(
        signalUri: Uri.parse('wss://192.168.1.20:8443/api/v1/rtc/signal'),
        token: 'device-token',
        sessionId: 's1',
        media: media,
        channelFactory: (_) async {
          final s = FakeChannel();
          sockets.add(s);
          return s;
        },
        connectTimeout: const Duration(milliseconds: 400),
        random: _FixedRandom(),
      );
    });

    tearDown(() async => r.stop());

    test('a failed peer is retried on a NEW signaling socket, which re-offers', () async {
      await r.start();
      await pump();
      await sockets.single.receive(ready());
      media.peer.state!('connected');
      await pump();
      expect(r.state, RtcState.live);
      media.peer.state!('failed'); // the Wi-Fi path went silent
      await pump();
      expect(r.state, RtcState.reconnecting);
      await Future<void>.delayed(const Duration(milliseconds: 1050)); // first back-off (1 s)
      expect(sockets, hasLength(2), reason: 'never reuse the possibly half-open socket');
      expect(sockets.first.closed, isTrue);
      await sockets.last.receive(ready());
      expect(sockets.last.ofType('offer'), hasLength(1));
      media.peer.state!('connected');
      await pump();
      expect(r.state, RtcState.live);
    });

    test('no "ready" from the laptop in time: the socket is closed and another attempt is scheduled', () async {
      await r.start();
      await pump();
      await Future<void>.delayed(const Duration(milliseconds: 500)); // > connectTimeout, no ready
      expect(sockets.single.closed, isTrue);
      expect(r.state, RtcState.reconnecting);
    });

    test('camera found closed when re-offering: it is reopened, not skipped silently', () async {
      await r.start();
      await pump();
      media.camera = false; // e.g. released by the system meanwhile
      await sockets.single.receive(ready());
      expect(media.camera, isTrue);
      expect(sockets.single.ofType('offer'), hasLength(1));
    });
  });

  test('backoff doubles and is capped at 15 s', () {
    final noJitter = _FixedRandom();
    expect(backoffDelay(0, random: noJitter).inMilliseconds, 1000);
    expect(backoffDelay(3, random: noJitter).inMilliseconds, 8000);
    expect(backoffDelay(10, random: noJitter).inMilliseconds, 15000);
  });

  test('unknown or malformed server messages are ignored', () async {
    await connect();
    await ch.receive({'type': 'connection', 'state': 'connected'});
    unawaited(Future<void>.value());
    expect(c.state, RtcState.live);
  });
}

class _FixedRandom implements Random {
  @override
  double nextDouble() => 0.5; // jitter factor 0
  @override
  bool nextBool() => false;
  @override
  int nextInt(int max) => 0;
}
