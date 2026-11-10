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

import 'fakes.dart';

/// Fake laptop server (same paths and JSON shapes as backend/app/api).
class FakeServer {
  final List<http.Request> requests = [];
  String pairCode = '123456';
  bool down = false;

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
    if (p == '/api/v1/questions' && req.method == 'POST') {
      final b = jsonDecode(req.body) as Map;
      final fr = b['language'] == 'fr';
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
}

class Harness {
  Harness({Map<String, String>? store}) : store = MemStore(store);
  final server = FakeServer();
  final MemStore store;
  final media = FakeMedia();
  final channel = FakeChannel();
  final speaker = FakeSpeaker();
  final recorder = FakeRecorder();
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
    recorder: recorder,
  );
}

const paired = {
  'lang': 'en',
  'langChosen': '1',
  'consented': '1',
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
  for (var i = 0; i < 200; i++) {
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
    await until(() => h.speaker.spoken.isNotEmpty, what: 'connected announcement');
  });
}

void main() {
  test('every English string has a French translation', () {
    expect(missingFrenchKeys(), isEmpty);
  });

  testWidgets('first launch: language -> consent (tick required) -> typed pairing code (no QR needed)', (tester) async {
    final h = await boot(tester);
    expect(find.text('Choose your language'), findsOneWidget);
    expect(find.text('Hear instructions'), findsOneWidget);
    await tester.tap(find.text('English'));
    await tester.pumpAndSettle();

    expect(find.text('Before you start'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Accept and continue'), 200);
    await tester.tap(find.text('Accept and continue'));
    await tester.pumpAndSettle();
    expect(find.text('Please tick the box to agree before continuing.'), findsOneWidget);
    await tester.tap(find.text('I understand and agree to these terms'));
    await tester.tap(find.text('Accept and continue'));
    await tester.pumpAndSettle();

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
  });

  testWidgets('unreachable laptop gives a plain explanation', (tester) async {
    final h = await boot(tester, store: {'lang': 'en', 'langChosen': '1', 'consented': '1'});
    h.server.down = true;
    await tester.enterText(find.widgetWithText(TextField, 'Laptop address'), 'https://10.0.0.9:8443');
    await tester.enterText(find.widgetWithText(TextField, 'Pairing code'), '123456');
    await tester.runAsync(() => tester.tap(find.text('Pair phone')));
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(find.textContaining('Cannot reach the laptop'), findsOneWidget);
  });

  testWidgets('French: onboarding text and the assistance screen are in French', (tester) async {
    await boot(tester, store: {...paired, 'lang': 'fr'});
    expect(find.text('Démarrer l’assistance'), findsOneWidget);
    expect(find.textContaining('Micro: éteint'), findsOneWidget);
  });

  testWidgets('Start assistance -> live; status list; Ask AI (typed) answer spoken ONCE', (tester) async {
    final h = await boot(tester, store: paired);
    expect(find.text('Microphone: off'), findsOneWidget);
    await startLive(tester, h);
    expect(find.text('Connection: connected'), findsOneWidget);
    expect(find.text('Camera: on'), findsOneWidget);
    expect(h.speaker.spoken, contains('Camera connected. You can ask a question or request a person.'));
    expect(find.text('Ask AI'), findsOneWidget);
    expect(find.text('Speak to a person'), findsOneWidget);

    await tester.tap(find.text('More options'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Type a question'), 'What does the sign say?');
    await tester.runAsync(() async {
      await tester.tap(find.text('Send question'));
      await pump();
    });
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(find.text('The sign says: “EXIT”.'), findsOneWidget);
    expect(h.speaker.spoken.where((s) => s == 'The sign says: EXIT.'), hasLength(1));
    final ask = h.server.requests.firstWhere((r) => r.url.path == '/api/v1/questions');
    expect(jsonDecode(ask.body), containsPair('input_mode', 'text'));
    expect(ask.headers['Authorization'], 'Bearer tok-1');

    await tester.scrollUntilVisible(find.text('Repeat last answer'), 200);
    await tester.runAsync(() => tester.tap(find.text('Repeat last answer')));
    await tester.runAsync(pump);
    expect(h.speaker.spoken.where((s) => s == 'The sign says: EXIT.'), hasLength(2));
  });

  testWidgets('"Speak answers" off: the answer is left to the screen reader, not spoken by the app', (tester) async {
    final h = await boot(tester, store: {...paired, 'speakAnswers': '0'});
    await startLive(tester, h);
    final said = <String>[];
    h.state.announcements.listen((a) => said.add(a.text));
    await tester.runAsync(() => h.state.askText('What does the sign say?'));
    await tester.pumpAndSettle();
    expect(h.speaker.spoken, isNot(contains('The sign says: EXIT.')));
    expect(said, contains('The sign says: “EXIT”.'));
  });

  testWidgets('incoming call dialog: named, decline/accept, microphone only after Accept', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await tester.runAsync(() => h.channel.receive(callState('ringing', 'operator')));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsOneWidget);
    expect(find.text('Your helper wants to talk'), findsOneWidget);
    expect(find.text('Accept or decline. Your microphone turns on only if you accept.'), findsOneWidget);
    expect(h.media.peer.attachCalls, 0);

    await tester.tap(find.text('Accept'));
    await tester.pump();
    expect(h.channel.ofType('call_accept'), hasLength(1));
    await tester.runAsync(() => h.channel.receive(callState('active', 'operator')));
    await tester.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNothing);
    expect(h.media.peer.micAttached, isTrue);
    expect(find.text('Microphone: on for call'), findsOneWidget);
    expect(find.text('End call'), findsOneWidget);

    await tester.tap(find.text('End call'));
    await tester.runAsync(pump);
    await tester.runAsync(() => h.channel.receive(callState('idle', null, 'hangup:phone')));
    await tester.pumpAndSettle();
    expect(h.media.peer.micAttached, isFalse);
    expect(h.speaker.spoken, contains('The call has ended.'));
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

  testWidgets('Stop assistance asks for confirmation (Cancel first), then releases the camera', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    await tester.scrollUntilVisible(find.text('Stop assistance'), 200);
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
    expect(find.text('Start assistance'), findsOneWidget);
    expect(h.server.requests.any((r) => r.url.path == '/api/v1/sessions/s1/end'), isTrue);
  });

  testWidgets('Erase my session: confirmation, then the deletion counts are announced', (tester) async {
    final h = await boot(tester, store: {...paired, 'lastSessionId': 's1'});
    await tester.tap(find.byTooltip('Settings and privacy'));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.text('Erase my session'), 200);
    await tester.tap(find.text('Erase my session'));
    await tester.pumpAndSettle();
    expect(find.text('Erase this session?'), findsOneWidget);
    await tester.runAsync(() => tester.tap(find.text('Yes, erase permanently')));
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(h.speaker.spoken.last, 'Session erased: 12 frames, 24 search vectors, 12 files and 2 questions deleted.');
    expect(h.server.requests.any((r) => r.method == 'DELETE' && r.url.path == '/api/v1/sessions/s1'), isTrue);
  });

  testWidgets('voice question: microphone permission denied suggests typing', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    h.recorder.permission = false;
    await tester.runAsync(() => tester.tap(find.text('Ask AI')));
    await tester.runAsync(pump);
    await tester.pumpAndSettle();
    expect(find.text('Microphone blocked. You can type your question instead.'), findsWidgets);
    expect(h.recorder.recording, isFalse);
  });

  testWidgets('touch targets are at least 48 dp; the main actions are 64 dp tall', (tester) async {
    final h = await boot(tester, store: paired);
    await startLive(tester, h);
    for (final label in ['Ask AI', 'Speak to a person', 'More options']) {
      final size = tester.getSize(
        find.ancestor(of: find.text(label), matching: find.bySubtype<ButtonStyleButton>()).first,
      );
      expect(size.height, greaterThanOrEqualTo(64), reason: label);
    }
    await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
    await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
    await expectLater(tester, meetsGuideline(textContrastGuideline));
  });
}
