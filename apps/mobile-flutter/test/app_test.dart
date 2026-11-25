import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:world_out_loud/main.dart';
import 'package:world_out_loud/src/app_state.dart';
import 'package:world_out_loud/src/l10n.dart';
import 'package:world_out_loud/src/net/api.dart';
import 'package:world_out_loud/src/rtc/rtc_controller.dart';
import 'package:world_out_loud/src/sensing.dart';

import 'fakes.dart';

/// Fake laptop server (same paths and JSON shapes as backend/app/api).
class FakeServer {
  final List<http.Request> requests = [];
  String pairCode = '123456';
  bool down = false;

  /// What "Whisper" hears in the next clip, and whether the laptop calls it noise.
  String heard = 'What does the sign say?';
  bool noiseOnly = false;
  String heardLang = 'en';

  /// When set, answers to questions wait for it (an answer "still being prepared").
  Completer<void>? askGate;

  /// States returned by successive walking questions ("Can I pass?"), for keep-checking tests.
  List<String> navStates = ['open'];

  late final MockClient client = MockClient((req) async {
    requests.add(req);
    if (down) throw const SocketException('unreachable');
    final p = req.url.path;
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
    if (p == '/api/v1/sessions/s1/end') return http.Response(jsonEncode({'id': 's1', 'status': 'ended'}), 200);
    return http.Response('{}', 404);
  });

  Iterable<http.Request> get transcribes => requests.where((r) => r.url.path == '/api/v1/questions/transcribe');
  Iterable<http.Request> get questions => requests.where((r) => r.url.path == '/api/v1/questions');
}

class Harness {
  Harness({Map<String, String>? store, this.endTapGuard = Duration.zero}) : store = MemStore(store);
  final Duration endTapGuard;
  final server = FakeServer();
  final MemStore store;
  final media = FakeMedia();
  final channel = FakeChannel();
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
      channelFactory: (_) async => channel,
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

Future<Harness> boot(WidgetTester tester, {Map<String, String>? store}) async {
  final h = Harness(store: store);
  await h.state.load();
  await tester.pumpWidget(WorldOutLoudApp(state: h.state));
  await tester.pumpAndSettle();
  return h;
}

/// Polls in REAL time (inside runAsync) until [cond] holds.
Future<void> until(bool Function() cond, {String what = 'condition'}) async {
  for (var i = 0; i < 300; i++) {
    if (cond()) return;
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  throw StateError('timed out waiting for $what');
}

/// Alternate real-time waits and UI pumps until [cond] holds (dialog results + HTTP in one flow).
Future<void> settleUntil(WidgetTester tester, bool Function() cond, {String what = 'condition'}) async {
  for (var i = 0; i < 100; i++) {
    if (cond()) {
      await tester.pumpAndSettle();
      return;
    }
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 10)));
    await tester.pump(const Duration(milliseconds: 50));
  }
  throw StateError('timed out waiting for $what');
}

/// Run a UI action whose effects are real async work (HTTP, signaling), then settle the UI.
Future<void> act(WidgetTester tester, Future<void> Function() f) async {
  await tester.runAsync(f);
  await tester.pumpAndSettle();
}

Future<void> startLive(WidgetTester tester, Harness h) async {
  await act(tester, () async {
    await tester.tap(find.text('Start assistance'));
    await until(() => h.channel.sent.isNotEmpty, what: 'signaling hello');
    await h.channel.receive(ready());
    await until(() => h.media.peers.isNotEmpty, what: 'peer connection');
    h.media.peer.state!('connected');
    await until(() => h.mic.running && h.state.voice == VoicePhase.listening, what: 'hands-free listening');
  });
}

/// Someone speaks near the phone; waits until the app has handled it (answer, command or silence).
Future<void> speak(WidgetTester tester, Harness h, String heard, {bool noise = false}) async {
  h.server.heard = heard;
  h.server.noiseOnly = noise;
  final before = h.server.transcribes.length;
  await act(tester, () async {
    await h.mic.say();
    await until(() => h.server.transcribes.length > before, what: 'clip sent for transcription');
    await until(() => h.state.voice != VoicePhase.thinking, what: 'utterance handled');
  });
}

void main() {
  test('every English string has a French translation', () {
    expect(missingFrenchKeys(), isEmpty);
  });

  testWidgets('first launch: language -> consent -> obstacle choice (off unless chosen) -> pairing', (tester) async {
    final h = await boot(tester);
    expect(find.text('Choose your language'), findsOneWidget);
    expect(find.text('Hear instructions'), findsOneWidget);
    await tester.tap(find.text('English'));
    await tester.pumpAndSettle();

    expect(find.text('Before you start'), findsOneWidget);
    expect(find.textContaining('the microphone listens so you can simply speak your question'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Accept and continue'), 200);
    await tester.ensureVisible(find.text('Accept and continue'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Accept and continue'));
    await tester.pumpAndSettle();
    expect(find.text('Please tick the box to agree before continuing.'), findsOneWidget);
    await tester.tap(find.text('I understand and agree to these terms'));
    await tester.tap(find.text('Accept and continue'));
    await tester.pumpAndSettle();

    expect(find.text('Obstacle warnings'), findsOneWidget);
    expect(find.textContaining('It never tells you that the way is clear'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Not now'), 200);
    await tester.ensureVisible(find.text('Not now'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Not now'));
    await tester.pumpAndSettle();
    expect(h.state.obstacleCues, isFalse);

    expect(find.text('Pair this phone'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextField, 'Laptop address'), 'https://192.168.1.20:8443');
    await tester.enterText(find.widgetWithText(TextField, 'Pairing code'), '12345');
    await tester.tap(find.text('Pair phone'));
    await tester.pumpAndSettle();
    expect(find.text('The code must be exactly 6 digits.'), findsOneWidget);

    await tester.enterText(find.widgetWithText(TextField, 'Pairing code'), '999999');
    await tester.runAsync(() => tester.tap(find.text('Pair phone')));
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(find.text('That code is invalid or has expired. Ask for a new code on the dashboard.'), findsOneWidget);

    await tester.enterText(find.widgetWithText(TextField, 'Pairing code'), '123456');
    await tester.runAsync(() => tester.tap(find.text('Pair phone')));
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(h.store.data['token'], 'tok-1');
    expect(find.text('Start assistance'), findsOneWidget);
    expect(h.media.camera, isFalse, reason: 'camera never starts without the user pressing Start assistance');
    expect(h.mic.starts, 0, reason: 'microphone never starts without the user pressing Start assistance');
  });

  testWidgets('people who accepted the old consent (mic only on request) are asked again', (tester) async {
    await boot(
      tester,
      store: {...paired}
        ..remove('consented2')
        ..['consented'] = '1',
    );
    expect(find.text('Before you start'), findsOneWidget);
  });

  testWidgets('unreachable laptop gives a plain explanation', (tester) async {
    final h = await boot(tester, store: {'lang': 'en', 'langChosen': '1', 'consented2': '1', 'obstacleChosen': '1'});
    h.server.down = true;
    await tester.enterText(find.widgetWithText(TextField, 'Laptop address'), 'https://10.0.0.9:8443');
    await tester.enterText(find.widgetWithText(TextField, 'Pairing code'), '123456');
    await tester.runAsync(() => tester.tap(find.text('Pair phone')));
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(find.textContaining('Cannot reach the laptop'), findsOneWidget);
  });

  testWidgets('French: the assistance screen is in French', (tester) async {
    await boot(tester, store: {...paired, 'lang': 'fr'});
    expect(find.text('Démarrer l’assistance'), findsOneWidget);
    expect(find.text('Assistance désactivée'), findsOneWidget);
    expect(find.text('Comment ça marche'), findsOneWidget);
  });

  testWidgets('hands-free: no Ask button, no text box; speaking a question gets ONE spoken answer', (tester) async {
    final h = await boot(tester, store: paired);
    expect(h.mic.starts, 0);
    await startLive(tester, h);
    expect(h.speaker.spoken, contains('Ready. Ask your question, or say help.'));
    expect(find.byType(TextField), findsNothing, reason: 'no typed questions');
    expect(find.text('Ask AI'), findsNothing);
    expect(find.text('Listening'), findsOneWidget);
    expect(find.text('Pause listening'), findsOneWidget);

    await speak(tester, h, 'What does the sign say?');
    final clip = h.server.transcribes.single;
    expect(clip.headers['Authorization'], 'Bearer tok-1');
    final body = latin1.decode(clip.bodyBytes);
    expect(body, contains('audio/wav'));
    expect(body, contains('RIFF'));
    final ask = jsonDecode(h.server.questions.single.body) as Map;
    expect(ask['text'], 'What does the sign say?');
    expect(ask['input_mode'], 'voice');
    expect(h.speaker.spoken.where((s) => s == 'The sign says: EXIT.'), hasLength(1));
    expect(h.haptics, contains(Haptic.heard));
    expect(find.text('The sign says: “EXIT”.'), findsOneWidget);
    expect(h.state.voice, VoicePhase.listening, reason: 'back to listening after the answer');
  });

  testWidgets('talk nearby that is not for the assistant is ignored: no question, nothing said', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    final spokenBefore = h.speaker.spoken.length;
    await speak(tester, h, "I'm a DJ.");
    await speak(tester, h, 'Give me your hand.');
    expect(h.server.questions, isEmpty);
    expect(h.speaker.spoken.length, spokenBefore, reason: 'silent');
    expect(h.state.ignoredNotForMe, 2);
    await speak(tester, h, "What's in front of me");
    expect(h.server.questions, hasLength(1), reason: 'a real request still gets an answer');
  });

  testWidgets('background noise / Whisper "Thank you." is ignored silently: no question, nothing said', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    final spokenBefore = h.speaker.spoken.length;
    await speak(tester, h, '', noise: true);
    expect(h.server.questions, isEmpty);
    expect(h.speaker.spoken.length, spokenBefore);
    expect(h.state.ignoredNoise, 1);
    expect(h.state.voice, VoicePhase.listening);
  });

  testWidgets('the app never answers its own voice (echo of what it just said)', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await speak(tester, h, 'Ready. Ask your question, or say help.');
    expect(h.server.questions, isEmpty);
    expect(h.state.ignoredNoise, 1);
  });

  testWidgets('while the app talks, the microphone input is ignored; the big button stops it', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    h.speaker.hold = true;
    await act(tester, () async {
      await h.mic.say();
      await until(() => h.state.voice == VoicePhase.speaking, what: 'answer being spoken');
    });
    expect(find.text('Stop talking'), findsOneWidget);
    final clips = h.server.transcribes.length;
    await act(tester, () async {
      await h.mic.say(); // the loudspeaker heard by the microphone
      await pump();
    });
    expect(h.server.transcribes.length, clips, reason: 'nothing sent while the app is speaking');
    await act(tester, () async {
      await tester.tap(find.text('Stop talking'));
      await until(() => h.state.voice == VoicePhase.listening, what: 'listening again');
    });
    expect(h.speaker.stops, greaterThan(0));
    h.speaker.hold = false;
  });

  testWidgets('voice commands: repeat, pause; the big button resumes listening', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await speak(tester, h, 'What does the sign say?');
    await speak(tester, h, 'Repeat, please.');
    expect(h.server.questions, hasLength(1), reason: 'a command is not sent to the AI');
    expect(h.speaker.spoken.where((s) => s == 'The sign says: EXIT.'), hasLength(2));

    await speak(tester, h, 'Pause listening');
    expect(h.mic.running, isFalse);
    expect(h.state.voice, VoicePhase.paused);
    expect(find.text('Listen again'), findsOneWidget);
    expect(h.speaker.spoken.last, 'Paused. Tap to listen again.');

    await act(tester, () async {
      await tester.tap(find.text('Listen again'));
      await until(() => h.mic.running, what: 'microphone back on');
    });
    expect(h.state.voice, VoicePhase.listening);
  });

  testWidgets('a tap ANYWHERE on the screen pauses, and again resumes (no button to find)', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    final status = tester.getRect(find.text('Listening'));
    await act(tester, () async {
      await tester.tapAt(status.center); // the status banner, not the big button
      await until(() => h.state.voice == VoicePhase.paused, what: 'paused');
    });
    expect(h.mic.running, isFalse);
    await act(tester, () async {
      await tester.tapAt(tester.getRect(find.text('Listening paused')).center);
      await until(() => h.mic.running, what: 'listening again');
    });
    // the real buttons still do their own thing
    await tester.tap(find.text('Stop assistance'));
    await tester.pumpAndSettle();
    expect(find.text('Stop assistance and end this session? The camera turns off and any call ends.'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(h.mic.running, isTrue);
  });

  testWidgets('keep checking: after a walking answer it re-checks and speaks ONLY when the way changes', (
    tester,
  ) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    h.server.navStates = ['open', 'open', 'open', 'blocked:chair', 'blocked:chair'];
    await speak(tester, h, 'Can I pass?');
    expect(h.speaker.spoken, contains('Walking answer: open.'));
    expect(h.state.guiding, isTrue);
    expect(h.speaker.spoken, contains(startsWith('Checking the way for one minute')));
    await act(tester, () => until(() => h.speaker.spoken.contains('Walking answer: blocked:chair.'), what: 'change'));
    expect(h.speaker.spoken.where((s) => s == 'Walking answer: open.'), hasLength(1), reason: 'no repeats');
    expect(h.haptics, contains(Haptic.warning));
    final checks = h.server.questions.where((r) => (jsonDecode(r.body) as Map)['input_mode'] == 'guide');
    expect(checks.length, greaterThanOrEqualTo(3));
    // "stop" ends it
    await speak(tester, h, 'Stop');
    expect(h.state.guiding, isFalse);
    expect(h.speaker.spoken.last, 'Stopped checking.');
    final n = h.server.questions.length;
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 400)));
    expect(h.server.questions.length, n, reason: 'no more checks after stop');
  });

  testWidgets('keep checking ends by itself after its time and says so', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await speak(tester, h, 'Can I pass?');
    expect(h.state.guiding, isTrue);
    await act(tester, () => until(() => !h.state.guiding, what: 'guiding ended'));
    expect(h.speaker.spoken, contains('Stopped checking the way.'));
  });

  testWidgets('"keep checking" by voice starts it; pausing stops it', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await speak(tester, h, 'Keep checking');
    expect(h.state.guiding, isTrue);
    expect((jsonDecode(h.server.questions.first.body) as Map)['text'], 'Can I pass?');
    await speak(tester, h, 'Pause');
    expect(h.state.guiding, isFalse);
  });

  testWidgets('speaking French switches the app to French and the answer comes in French', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    h.server.heardLang = 'fr';
    await speak(tester, h, "Qu'est-ce que dit le panneau ?");
    expect(h.state.lang, Lang.fr);
    expect((jsonDecode(h.server.questions.last.body) as Map)['language'], 'fr');
    expect(h.speaker.spoken.last, 'Le panneau indique : SORTIE.');
    final clip = latin1.decode(h.server.transcribes.last.bodyBytes);
    expect(clip, contains('auto:en'), reason: 'the language is detected, the current one is only the fallback');
    h.server.heardLang = 'en';
    await speak(tester, h, 'What does the sign say?');
    expect(h.state.lang, Lang.en);
  });

  testWidgets('the laptop-worded obstacle warning is spoken; "stop" escalation is not held back', (tester) async {
    final h = await boot(tester, store: {...paired, 'obstacleCues': '1'});
    await startLive(tester, h);
    const careful = 'Careful: a chair ahead, about 1 meter away. Step to your right, slowly.';
    const stop = 'Stop! A chair very close ahead.';
    await act(tester, () async {
      await h.channel.receive({'type': 'obstacle', 'position': 'ahead', 'ttc_s': null, 'level': 1, 'text': careful});
      await until(() => h.speaker.spoken.contains(careful), what: 'careful');
      await h.channel.receive({'type': 'obstacle', 'position': 'ahead', 'ttc_s': 0.8, 'level': 2, 'text': stop});
      await until(() => h.speaker.spoken.contains(stop), what: 'stop right after, despite the repeat gap');
    });
    expect(h.channel.ofType('obstacle_cues').single['lang'], 'en');
    await tester.runAsync(() => Future<void>.delayed(const Duration(seconds: 4)));
  });

  testWidgets('during a call "mute" is said, not tapped: the laptop recognises it and the phone confirms', (
    tester,
  ) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await tester.runAsync(() => h.channel.receive(callState('ringing', 'operator')));
    await tester.pumpAndSettle();
    expect(h.speaker.spoken, contains('Your helper wants to talk. Say accept, or decline.'));
    await speak(tester, h, 'Accept');
    await act(tester, () async {
      await h.channel.receive(callState('active', 'operator'));
      await until(() => h.media.peer.micAttached, what: 'call mic');
      await h.channel.receive({'type': 'call_command', 'command': 'mute'});
      await until(
        () => h.speaker.spoken.contains('Your microphone is muted for the helper. Say unmute to talk again.'),
      );
    });
    expect(h.state.rtc!.userMuted, isTrue);
    expect(h.media.peer.micEnabled, isTrue, reason: 'still live so the laptop can hear "unmute"');
    await act(tester, () async {
      await h.channel.receive({'type': 'call_command', 'command': 'unmute'});
      await until(() => h.speaker.spoken.contains('Your helper can hear you again.'));
    });
    expect(h.state.rtc!.userMuted, isFalse);
  });

  testWidgets('"Where am I?" says street, area, facing direction and the honest GPS accuracy', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await speak(tester, h, 'Where am I?');
    expect(
      h.speaker.spoken.last,
      'You are near Rue Hamra, Ras Beirut, Beirut. You are facing north-east. '
      'Accurate to about 8 meters.',
    );
    expect(h.server.questions, isEmpty, reason: 'answered on the phone');
    h.sensors.permission = false;
    await speak(tester, h, 'Where am I?');
    expect(h.speaker.spoken.last, 'Location is off. Say location on to turn it on.');
  });

  testWidgets('"Where am I?" with an imprecise fix names only the area, never coordinates', (tester) async {
    final h = await boot(tester, store: paired);
    h.sensors.fix = GeoFix(33.861749, 35.522755, 82.5, DateTime.now());
    h.sensors.place = pickPlace(const [
      RawPlace(name: 'VGP9+M4', street: '33.861749, 35.522755', subAdministrativeArea: 'Baabda District'),
      RawPlace(name: 'Some Shop', thoroughfare: 'Rue Mar Roukoz', subLocality: 'Hadat', locality: 'Baabda'),
    ]);
    await startLive(tester, h);
    await speak(tester, h, 'Where am I?');
    final said = h.speaker.spoken.last;
    expect(
      said,
      startsWith('You are roughly in Hadat, Baabda. You are facing north-east. The position is not precise here'),
    );
    expect(said, isNot(contains('33.')));
    expect(said, isNot(contains('Rue Mar Roukoz')), reason: 'an 80 m fix cannot tell streets apart');
    h.sensors.fix = GeoFix(33.861749, 35.522755, 9, DateTime.now());
    await speak(tester, h, 'Where am I?');
    expect(h.speaker.spoken.last, startsWith('You are near Some Shop, Rue Mar Roukoz, Hadat, Baabda.'));
  });

  testWidgets('location sharing is opt-in by voice; position updates then reach the laptop', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    expect(h.state.locationSharing, isFalse);
    await tester.runAsync(() => until(() => h.channel.ofType('capabilities').isNotEmpty, what: 'capabilities'));
    expect(h.channel.ofType('capabilities').single['compass'], isTrue);
    h.sensors.emit(LocationUpdate(h.sensors.fix!));
    await tester.runAsync(pump);
    expect(h.channel.ofType('location'), isEmpty, reason: 'not shared before opting in');
    await speak(tester, h, 'Turn on location');
    expect(h.state.locationSharing, isTrue);
    expect(h.speaker.spoken.last, startsWith('Location sharing on.'));
    h.sensors.emit(LocationUpdate(h.sensors.fix!));
    await tester.runAsync(pump);
    expect(h.channel.ofType('location').last['lat'], 33.8938);
  });

  testWidgets('"Emergency" shares the position once and calls the helper', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await speak(tester, h, 'Emergency');
    final e = h.channel.ofType('emergency').single;
    expect((e['lat'], e['lon']), (33.8938, 35.5018));
    expect(h.channel.ofType('call_request'), hasLength(1));
    expect(h.speaker.spoken, contains('I have alerted your helper and shared your position. Calling them now.'));
  });

  testWidgets('tilt hint, floor change and turning are spoken / sent', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await act(tester, () async {
      h.sensors.emit(TiltHint('down'));
      h.sensors.emit(FloorChange(1, byStairs: true));
      h.sensors.emit(MotionState(walking: true, turning: true));
      await pump();
    });
    expect(h.speaker.spoken, contains('Camera faces the floor. Raise the phone.'));
    expect(h.speaker.spoken, contains('You seem to have gone up about 1 floor, probably by stairs.'));
    expect(h.channel.ofType('motion').last, {'type': 'motion', 'walking': true, 'turning': true});
  });

  testWidgets('a question that only contains a command word still goes to the AI', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await speak(tester, h, 'Can you help me read this sign?');
    expect(h.server.questions, hasLength(1));
  });

  testWidgets('"help" explains what can be said, in the chosen language', (tester) async {
    final h = await boot(tester, store: {...paired, 'lang': 'fr'});
    await act(tester, () async {
      await tester.tap(find.text('Démarrer l’assistance'));
      await until(() => h.channel.sent.isNotEmpty);
      await h.channel.receive(ready());
      await until(() => h.media.peers.isNotEmpty);
      h.media.peer.state!('connected');
      await until(() => h.mic.running && h.state.voice == VoicePhase.listening);
    });
    await speak(tester, h, 'Aide');
    expect(h.speaker.spoken.last, startsWith('Posez simplement votre question à voix haute'));
  });

  testWidgets('incoming call: listening mic released BEFORE the call mic; "accept" by voice; back after', (
    tester,
  ) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await tester.runAsync(() => h.channel.receive(callState('ringing', 'operator')));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);
    expect(find.text('Your helper wants to talk'), findsOneWidget);
    expect(h.media.peer.attachCalls, 0);

    await speak(tester, h, 'Accept');
    expect(h.channel.ofType('call_accept'), hasLength(1));
    await act(tester, () async {
      await h.channel.receive(callState('active', 'operator'));
      await until(() => h.media.peer.micAttached, what: 'call mic');
    });
    expect(h.mic.running, isFalse, reason: 'the hands-free listener gave the microphone to the call');
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.text('End call'), findsOneWidget);
    expect(h.state.voice, VoicePhase.inCall);

    await act(tester, () async {
      await tester.tap(find.text('End call'));
      await pump();
      await h.channel.receive(callState('idle', null, 'hangup:phone'));
      await until(() => h.mic.running, what: 'listening again after the call');
    });
    expect(h.media.peer.micAttached, isFalse);
    expect(h.speaker.spoken, contains('The call has ended.'));
    expect(h.state.voice, VoicePhase.listening);
  });

  testWidgets('a command said while an answer is still being prepared is heard, and wins', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    final gate = h.server.askGate = Completer<void>();
    h.server.heard = 'What does the sign say?';
    await act(tester, () async {
      await h.mic.say();
      await until(() => h.server.questions.isNotEmpty && h.state.voice == VoicePhase.thinking, what: 'thinking');
    });
    // ordinary talk nearby while it thinks: transcribed, but not a second question
    h.server.heard = 'Spider-Man, hey Spider-Man.';
    var before = h.server.transcribes.length;
    await act(tester, () async {
      await h.mic.say();
      await until(() => h.server.transcribes.length > before, what: 'background talk checked');
      await pump();
    });
    expect(h.server.questions, hasLength(1));
    expect(h.state.voice, VoicePhase.thinking);
    // a command while it thinks: done at once, the pending answer is dropped
    h.server.heard = 'Where am I?';
    before = h.server.transcribes.length;
    await act(tester, () async {
      await h.mic.say();
      await until(() => h.speaker.spoken.any((s) => s.startsWith('You are near')), what: 'command done');
    });
    gate.complete();
    await act(tester, pump);
    expect(h.speaker.spoken, isNot(contains('The sign says: EXIT.')), reason: 'the stale answer is not spoken');
    expect(h.server.questions, hasLength(1));
  });

  testWidgets('incoming call: stops a pending answer; "yes" accepts; other talk is never sent to the AI', (
    tester,
  ) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    final gate = h.server.askGate = Completer<void>();
    h.server.heard = 'What does the sign say?';
    await act(tester, () async {
      await h.mic.say();
      await until(() => h.state.voice == VoicePhase.thinking, what: 'thinking');
      await h.channel.receive(callState('ringing', 'operator'));
      await until(() => h.speaker.spoken.any((s) => s.contains('wants to talk')), what: 'call announced');
    });
    expect(h.state.voice, isNot(VoicePhase.thinking), reason: 'the call comes first');
    gate.complete();
    await speak(tester, h, 'Spider-Man, hey Spider-Man.');
    expect(h.server.questions, hasLength(1), reason: 'nothing said while it rings goes to the AI');
    expect(h.channel.ofType('call_accept'), isEmpty);
    expect(h.speaker.spoken.last, 'Your helper is calling. Say accept, or decline.');
    expect(h.speaker.spoken, isNot(contains('The sign says: EXIT.')));
    await speak(tester, h, 'Yes.');
    expect(h.channel.ofType('call_accept'), hasLength(1));
  });

  testWidgets('a second tap meant for "Accept" does not hang up the call it just answered', (tester) async {
    final h = Harness(store: paired, endTapGuard: const Duration(seconds: 2));
    await h.state.load();
    await tester.pumpWidget(WorldOutLoudApp(state: h.state));
    await tester.pumpAndSettle();
    await startLive(tester, h);
    await tester.runAsync(() => h.channel.receive(callState('ringing', 'operator')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Accept'));
    await act(tester, () async {
      await h.channel.receive(callState('active', 'operator'));
      await pump();
    });
    expect(find.text('End call'), findsOneWidget);
    await tester.tap(find.text('End call')); // the double tap lands on the new button
    await tester.pump();
    expect(h.channel.ofType('call_end'), isEmpty, reason: 'a tap right after connecting is ignored');
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 2100)));
    await tester.tap(find.text('End call'));
    await tester.pump();
    expect(h.channel.ofType('call_end'), hasLength(1), reason: 'after the guard, End call works');
  });

  testWidgets('incoming call: "not now" declines', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await tester.runAsync(() => h.channel.receive(callState('ringing', 'operator')));
    await tester.pumpAndSettle();
    await speak(tester, h, 'Not now.');
    expect(h.channel.ofType('call_decline'), hasLength(1));
  });

  testWidgets('missed call: dialog closes and the user is told', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await tester.runAsync(() => h.channel.receive(callState('ringing', 'operator')));
    await tester.pumpAndSettle();
    await tester.runAsync(() => h.channel.receive(callState('idle', null, 'no_answer')));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNothing);
    expect(h.speaker.spoken, contains('You missed a call from your helper.'));
  });

  testWidgets('obstacle cue: opted in -> vibration + spoken "may be" warning, throttled; off -> silent', (
    tester,
  ) async {
    final h = await boot(tester, store: {...paired, 'obstacleCues': '1'});
    await startLive(tester, h);
    expect(h.channel.ofType('obstacle_cues').single['enabled'], isTrue);
    await act(tester, () async {
      await h.channel.receive({'type': 'obstacle', 'position': 'ahead', 'ttc_s': 1.4});
      await until(() => h.speaker.spoken.contains('Careful, something may be close ahead.'), what: 'warning');
    });
    expect(h.haptics, contains(Haptic.warning));
    expect(find.text('Careful, something may be close ahead.'), findsOneWidget);
    await act(tester, () => h.channel.receive({'type': 'obstacle', 'position': 'left', 'ttc_s': 1.2}));
    expect(h.speaker.spoken.where((s) => s.startsWith('Careful')), hasLength(1), reason: 'throttled (3 s)');
    expect(h.speaker.spoken.any((s) => s.toLowerCase().contains('safe') || s.contains('clear')), isFalse);

    await speak(tester, h, 'Obstacle warnings off');
    expect(h.channel.ofType('obstacle_cues').last['enabled'], isFalse);
    expect(h.store.data['obstacleCues'], '0');
    expect(h.speaker.spoken.last, 'Obstacle warnings off.');
    await tester.runAsync(() => Future<void>.delayed(const Duration(seconds: 4))); // banner timer + throttle
    await act(tester, () => h.channel.receive({'type': 'obstacle', 'position': 'ahead', 'ttc_s': 1.0}));
    expect(h.speaker.spoken.where((s) => s.startsWith('Careful')), hasLength(1), reason: 'switched off');
  });

  testWidgets('microphone permission denied: told plainly; the big button retries', (tester) async {
    final h = await boot(tester, store: paired);
    h.mic.permission = false;
    await act(tester, () async {
      await tester.tap(find.text('Start assistance'));
      await until(() => h.channel.sent.isNotEmpty);
      await h.channel.receive(ready());
      await until(() => h.media.peers.isNotEmpty);
      h.media.peer.state!('connected');
      await until(() => h.state.voice == VoicePhase.micDenied, what: 'mic denied');
    });
    expect(find.text('Microphone blocked'), findsOneWidget);
    expect(h.speaker.spoken, contains(startsWith('The microphone is blocked, so I cannot hear your questions.')));
    h.mic.permission = true;
    await act(tester, () async {
      await tester.tap(find.text('Listen again'));
      await until(() => h.mic.running, what: 'microphone on');
    });
    expect(h.state.voice, VoicePhase.listening);
  });

  testWidgets('"Speak answers" off: the answer is left to the screen reader, not spoken by the app', (tester) async {
    final h = await boot(tester, store: {...paired, 'speakAnswers': '0'});
    await startLive(tester, h);
    final said = <String>[];
    h.state.announcements.listen((a) => said.add(a.text));
    await speak(tester, h, 'What does the sign say?');
    expect(h.speaker.spoken, isNot(contains('The sign says: EXIT.')));
    expect(said, contains('The sign says: “EXIT”.'));
  });

  testWidgets('Stop assistance asks for confirmation (Cancel first), then releases camera AND microphone', (
    tester,
  ) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await tester.tap(find.text('Stop assistance'));
    await tester.pumpAndSettle();
    expect(find.text('Stop assistance and end this session? The camera turns off and any call ends.'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(h.media.camera, isTrue);
    await tester.tap(find.text('Stop assistance'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Stop assistance').last);
    await settleUntil(
      tester,
      () => h.server.requests.any((r) => r.url.path == '/api/v1/sessions/s1/end'),
      what: 'end session',
    );
    expect(h.media.camera, isFalse);
    expect(h.mic.running, isFalse);
    expect(find.text('Start assistance'), findsOneWidget);
  });

  testWidgets('Erase my session: confirmation, then the deletion counts are announced', (tester) async {
    final h = await boot(tester, store: {...paired, 'lastSessionId': 's1'});
    await tester.tap(find.byTooltip('Settings and privacy'));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.text('Erase my session'), 200);
    await tester.pumpAndSettle(); // let the list lay out at its new scroll position before tapping
    await tester.tap(find.text('Erase my session'));
    await tester.pumpAndSettle();
    expect(find.text('Erase this session?'), findsOneWidget);
    await tester.runAsync(() => tester.tap(find.text('Yes, erase permanently')));
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(h.speaker.spoken.last, 'Session erased: 12 frames, 24 search vectors, 12 files and 2 questions deleted.');
    expect(h.server.requests.any((r) => r.method == 'DELETE' && r.url.path == '/api/v1/sessions/s1'), isTrue);
  });

  testWidgets('Settings: obstacle warnings can be switched on and off', (tester) async {
    final h = await boot(tester, store: paired);
    await tester.tap(find.byTooltip('Settings and privacy'));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.text('Obstacle warnings'), 200);
    await tester.runAsync(() => tester.tap(find.text('Obstacle warnings')));
    await tester.pumpAndSettle();
    expect(h.state.obstacleCues, isTrue);
    expect(h.store.data['obstacleCues'], '1');
  });

  for (final size in [const Size(320, 640), const Size(412, 915)]) {
    testWidgets('blind-first layout at ${size.width.toInt()} dp: huge main button, big targets, no overflow', (
      tester,
    ) async {
      tester.view.physicalSize = size * tester.view.devicePixelRatio;
      addTearDown(tester.view.resetPhysicalSize);
      final h = await boot(tester, store: paired);
      final start = tester.getSize(find.bySemanticsLabel('Start assistance'));
      expect(start.height, greaterThanOrEqualTo(160));
      await startLive(tester, h);
      final main = tester.getSize(find.bySemanticsLabel(RegExp('^Listening. Pause listening')));
      expect(main.height, greaterThanOrEqualTo(160));
      expect(main.width, greaterThanOrEqualTo(size.width - 40));
      for (final label in ['Repeat', 'Speak to a person', 'Stop assistance']) {
        final b = tester.getSize(
          find.ancestor(of: find.text(label), matching: find.bySubtype<ButtonStyleButton>()).first,
        );
        expect(b.height, greaterThanOrEqualTo(64), reason: label);
      }
      expect(tester.takeException(), isNull, reason: 'no layout overflow');
      await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      await expectLater(tester, meetsGuideline(textContrastGuideline));
    });
  }
}
