import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:world_out_loud/src/app_state.dart';
import 'package:world_out_loud/src/net/api.dart';
import 'package:world_out_loud/src/net/discovery.dart';
import 'package:world_out_loud/src/rtc/rtc_controller.dart';

import 'fakes.dart';

/// Fake laptop server (same paths and JSON shapes as backend/app/api).
class FakeServer {
  final List<http.Request> requests = [];
  String pairCode = '123456';
  bool down = false;

  /// Answer to the short "describe what is in front of me" asked after "where am I".
  String sceneText = 'A table and a chair, about two meters ahead. A window on the left.';
  bool sceneAbstains = false;

  /// Questions the user asked (not the automatic scene description).
  Iterable<http.Request> get userQuestions => questions.where(
    (r) => !'${(jsonDecode(r.body) as Map)['text']}'.startsWith(RegExp('Describe briefly|Décris brièvement')),
  );

  /// Hosts that do not answer (the laptop moved to another address).
  Set<String> downFor = {};

  /// What "Whisper" hears in the next clip, and whether the laptop calls it noise.
  String heard = 'What does the sign say?';
  bool noiseOnly = false;
  String heardLang = 'en';

  /// When set, answers to questions wait for it (an answer "still being prepared").
  Completer<void>? askGate;

  /// States returned by successive walking questions ("Can I pass?"), for keep-checking tests.
  List<String> navStates = ['open'];

  /// Helper-approval pairing: what the next poll answers (pending | approved | denied | expired).
  String pairState = 'pending';
  String pairNumber = '427';
  int pairRequestsMade = 0;

  late final MockClient client = MockClient((req) async {
    requests.add(req);
    if (down || downFor.contains(req.url.host)) throw const SocketException('unreachable');
    final p = req.url.path;
    if (p == '/api/v1/devices/pair-requests' && req.method == 'POST') {
      pairRequestsMade++;
      return http.Response(
        jsonEncode({'request_id': 'r$pairRequestsMade', 'poll_secret': 'sec', 'expires_in': 600, 'number': pairNumber}),
        201,
      );
    }
    if (p.startsWith('/api/v1/devices/pair-requests/')) {
      if (req.headers['X-Poll-Secret'] != 'sec') return http.Response(jsonEncode({'detail': 'wrong poll secret'}), 403);
      if (p != '/api/v1/devices/pair-requests/r$pairRequestsMade' || pairState == 'expired') {
        return http.Response(jsonEncode({'detail': 'not found'}), 404);
      }
      final st = pairState;
      if (st != 'pending') pairState = 'expired'; // the answer is delivered once
      return http.Response(
        jsonEncode({
          'status': st,
          'token': st == 'approved' ? 'tok-2' : null,
          'role': st == 'approved' ? 'device' : null,
        }),
        200,
      );
    }
    if (p == '/api/v1/devices/pair') {
      final b = jsonDecode(req.body) as Map;
      return b['code'] == pairCode
          ? http.Response(jsonEncode({'token': 'tok-1', 'role': 'device'}), 200)
          : http.Response(jsonEncode({'detail': 'invalid or expired pairing code'}), 400);
    }
    if (p == '/api/v1/sessions' && req.method == 'POST') {
      return http.Response(jsonEncode({'id': 's1', 'language': 'en', 'status': 'created'}), 201);
    }
    if (p == '/api/v1/questions/transcribe') {
      return http.Response(
        jsonEncode({
          'text': noiseOnly ? '' : heard,
          'noise_only': noiseOnly,
          'language': heardLang,
          'language_probability': 0.95,
          'duration_s': 1.0,
          'asr_ms': 420.0,
          'model': 'faster-whisper-small(int8)',
        }),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    if (p == '/api/v1/questions' && req.method == 'POST') {
      await askGate?.future;
      final b = jsonDecode(req.body) as Map;
      final fr = b['language'] == 'fr';
      if ('${b['text']}'.startsWith(RegExp('Describe briefly|Décris brièvement'))) {
        return http.Response(
          jsonEncode({
            'id': 'd${requests.length}',
            'text': sceneText,
            'spoken_text': sceneText,
            'abstained': sceneAbstains,
            'mode': 'evidence',
            'language': b['language'],
          }),
          200,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }
      if ('${b['text']}'.toLowerCase().contains('pass')) {
        // a walking question: the next scripted state (the last one repeats)
        final st = navStates.length > 1 ? navStates.removeAt(0) : navStates.first;
        return http.Response(
          jsonEncode({
            'id': 'n${requests.length}',
            'text': 'Walking answer: $st.',
            'spoken_text': 'Walking answer: $st.',
            'abstained': false,
            'mode': 'guidance',
            'language': b['language'],
            'reasons': ['live_frame', 'nav_state:$st'],
          }),
          200,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }
      return http.Response(
        jsonEncode({
          'id': 'a1',
          'text': fr ? 'Le panneau indique : « SORTIE ».' : 'The sign says: “EXIT”.',
          'spoken_text': fr ? 'Le panneau indique : SORTIE.' : 'The sign says: EXIT.',
          'abstained': false,
          'mode': 'evidence',
          'language': b['language'],
        }),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    if (p == '/api/v1/sessions/s1' && req.method == 'DELETE') {
      return http.Response(jsonEncode({'frames': 12, 'vectors': 24, 'files': 12, 'queries': 2}), 200);
    }
    if (p == '/api/v1/sessions/s1' && req.method == 'PATCH') {
      return http.Response(jsonEncode({'id': 's1', 'status': 'live', ...jsonDecode(req.body) as Map}), 200);
    }
    if (p == '/api/v1/sessions/s1/end') return http.Response(jsonEncode({'id': 's1', 'status': 'ended'}), 200);
    return http.Response('{}', 404);
  });

  Iterable<http.Request> get transcribes => requests.where((r) => r.url.path == '/api/v1/questions/transcribe');
  Iterable<http.Request> get sessionPatches =>
      requests.where((r) => r.url.path == '/api/v1/sessions/s1' && r.method == 'PATCH');
  Iterable<http.Request> get sessionCreates =>
      requests.where((r) => r.url.path == '/api/v1/sessions' && r.method == 'POST');
  Iterable<http.Request> get questions => requests.where((r) => r.url.path == '/api/v1/questions');
}

class Harness {
  Harness({
    Map<String, String>? store,
    this.endTapGuard = Duration.zero,
    this.autoStart = false,
    this.permissions = true,
    this.discovery,
  }) : store = MemStore(store);
  final Duration endTapGuard;

  /// Legacy tests start assistance with the (fallback) button; the auto-start tests turn this on.
  final bool autoStart;

  /// What the Android permission dialogs answer (microphone allowed?).
  bool permissions;
  int permissionRequests = 0;
  final ServerDiscovery? discovery;
  final server = FakeServer();
  final MemStore store;
  final media = FakeMedia();

  /// The current signaling channel (a new one after the previous was closed: assistance started again).
  FakeChannel channel = FakeChannel();
  final speaker = FakeSpeaker();
  final mic = FakeMic();
  final sensors = FakeSensors();
  final haptics = <Haptic>[];
  late final AppState state = AppState(
    store: store,
    apiFactory: (url, token) => Api(baseUrl: url, client: server.client, token: token),
    rtcFactory: (api, token, sid) => RtcController(
      signalUri: api.signalingUri(),
      token: token,
      sessionId: sid,
      media: media,
      channelFactory: (_) async => channel.closed ? (channel = FakeChannel()) : channel,
    ),
    speaker: speaker,
    mic: mic,
    sensors: sensors,
    haptic: (k) async => haptics.add(k),
    echoTail: Duration.zero,
    thinkingCueAfter: const Duration(minutes: 5),
    guideInterval: const Duration(milliseconds: 80),
    guideDuration: const Duration(seconds: 3),
    callPromptEvery: Duration.zero,
    endTapGuard: endTapGuard,
    autoStart: autoStart,
    requestPermissions: () async {
      permissionRequests++;
      mic.permission = permissions;
      return permissions;
    },
    pairPollEvery: const Duration(milliseconds: 20),
    pairRepeatEvery: const Duration(milliseconds: 500),
    setupRepromptGap: Duration.zero,
    setupRepeatEvery: const Duration(milliseconds: 300),
    discovery: discovery,
    builtInServer: 'https://192.168.1.20:8443',
  );
}

const paired = {
  'lang': 'en',
  'langChosen': '1',
  'consented2': '1',
  'obstacleChosen': '1',
  'token': 'tok-1',
  'server': 'https://192.168.1.20:8443',
};

/// Polls in REAL time until [cond] holds.
Future<void> until(bool Function() cond, {String what = 'condition'}) async {
  for (var i = 0; i < 300; i++) {
    if (cond()) return;
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  throw StateError('timed out waiting for $what');
}
