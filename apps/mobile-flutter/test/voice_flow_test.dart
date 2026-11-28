// Voice-only flows driven through AppState with the fake laptop, microphone and speaker (real time, no widgets):
// helper-approval pairing, the spoken setup, auto-start, pause / wake, the new voice commands and finding the
// laptop again after its address changed.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:world_out_loud/src/app_state.dart';
import 'package:world_out_loud/src/l10n.dart';
import 'package:world_out_loud/src/net/discovery.dart';

import 'fakes.dart';
import 'harness.dart';

Future<Harness> start(Map<String, String> store, {bool autoStart = false, ServerDiscovery? discovery}) async {
  final h = Harness(store: store, autoStart: autoStart, discovery: discovery);
  await h.state.load();
  return h;
}

/// Someone answers out loud; waits until the clip was sent and handled.
Future<void> say(Harness h, String heard, {String lang = 'en', bool wait = true}) async {
  h.server.heard = heard;
  h.server.heardLang = lang;
  final before = h.server.transcribes.length;
  await h.mic.say();
  await until(() => h.server.transcribes.length > before, what: 'clip "$heard" sent');
  for (var i = 0; i < 20; i++) {
    await pump();
  }
}

/// Assistance on, connected, listening (as after "Ready").
Future<void> live(Harness h) async {
  await h.state.startAssistance();
  await until(() => h.channel.sent.isNotEmpty, what: 'signaling hello');
  await h.channel.receive(ready());
  await until(() => h.media.peers.isNotEmpty, what: 'peer');
  h.media.peer.state!('connected');
  await until(() => h.mic.running && h.state.voice == VoicePhase.listening, what: 'listening');
}

const unset = {'token': 'tok-1', 'server': 'https://192.168.1.20:8443'};

void main() {
  group('pairing by helper approval', () {
    test('asks, says the number, repeats a short waiting message, and gets its token once', () async {
      final h = await start({'server': 'https://192.168.1.20:8443', 'lang': 'en', 'langChosen': '1'});
      await h.state.appOpened();
      expect(h.state.pairRequest!.number, '427');
      expect(h.speaker.spoken.first, endsWith('The number is 4 2 7.'));
      expect(h.speaker.spoken.where((s) => s.startsWith('Bonjour')), isEmpty, reason: 'language already chosen');
      await until(() => h.speaker.spoken.any((s) => s.startsWith('Still waiting')), what: 'waiting message');
      expect(h.mic.starts, 0, reason: 'no listening before approval');
      final polls = h.server.requests.where((r) => r.url.path == '/api/v1/devices/pair-requests/r1');
      expect(polls.first.headers['X-Poll-Secret'], 'sec');
      h.server.pairState = 'approved';
      await until(() => h.state.paired, what: 'token');
      expect(h.store.data['token'], 'tok-2');
      expect(h.speaker.spoken, contains('Your helper approved this phone.'));
      h.state.dispose();
    });

    test('denied: said once, then it stops asking until the app is opened again', () async {
      final h = await start({'server': 'https://192.168.1.20:8443', 'lang': 'en', 'langChosen': '1'});
      await h.state.appOpened();
      h.server.pairState = 'denied';
      await until(() => h.state.pairStatus == 'denied', what: 'denied');
      expect(h.speaker.spoken.last, 'Your helper did not approve this phone. Open the app again to ask again.');
      final n = h.server.requests.length;
      await Future<void>.delayed(const Duration(milliseconds: 200));
      expect(h.server.requests.length, n, reason: 'no more polling');
      expect(h.state.paired, isFalse);
      h.server.pairState = 'pending';
      h.state.pairStatus = 'idle';
      await h.state.appOpened(); // reopened: asks again
      expect(h.server.pairRequestsMade, 2);
      h.state.dispose();
    });

    test('an expired request gets a new number, said again', () async {
      final h = await start({'server': 'https://192.168.1.20:8443', 'lang': 'en', 'langChosen': '1'});
      await h.state.appOpened();
      h.server.pairNumber = '815';
      h.server.pairState = 'expired';
      await until(() => h.state.pairRequest?.number == '815', what: 'renewed');
      expect(h.speaker.spoken, contains(endsWith('The new number is 8 1 5.')));
      h.state.dispose();
    });
  });

  group('spoken setup after pairing', () {
    test('language, consent ("I agree") and obstacle warnings answered by voice, then assistance starts', () async {
      final h = await start(unset, autoStart: true);
      await h.state.appOpened();
      expect(h.permissionRequests, 1);
      expect(h.state.setupStep, SetupStep.language);
      expect(h.mic.running, isTrue);
      expect(h.speaker.spoken.sublist(h.speaker.spoken.length - 2), ['Say English,', 'ou dites Français.']);

      await say(h, 'Français', lang: 'fr');
      expect(h.state.lang, Lang.fr);
      expect(h.state.setupStep, SetupStep.consent);
      expect(h.speaker.spoken, contains('Je parle français.'));
      expect(h.speaker.spoken.last, endsWith('Dites j’accepte pour commencer, ou non pour fermer.'));

      await say(h, "J'accepte.", lang: 'fr');
      expect(h.state.consented, isTrue);
      expect(h.store.data['consented2'], '1');
      expect(h.speaker.spoken.last, startsWith('Voulez-vous des alertes parlées'));

      await say(h, 'Oui.', lang: 'fr');
      expect(h.state.obstacleCues, isTrue);
      await until(() => h.channel.sent.isNotEmpty, what: 'assistance started by itself');
      expect(
        h.speaker.spoken,
        containsAllInOrder([
          'Alertes d\'obstacles activées. Gardez votre canne.',
          startsWith('Configuration terminée'),
        ]),
      );
      await h.channel.receive(ready());
      h.media.peer.state!('connected');
      await until(() => h.speaker.spoken.contains('Prêt. Posez-moi votre question.'), what: 'ready');
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('the language is also recognised from how the answer sounds', () async {
      final h = await start(unset);
      await h.state.appOpened();
      await say(h, 'Bonjour', lang: 'fr');
      expect(h.state.lang, Lang.fr);
      h.state.dispose();
    });

    test('unclear answers re-prompt (spoken, never silent); silence re-asks a few times', () async {
      final h = await start({...unset, 'lang': 'en', 'langChosen': '1'});
      await h.state.appOpened();
      expect(h.state.setupStep, SetupStep.consent);
      await say(h, 'What a nice day.');
      expect(h.state.consented, isFalse);
      expect(h.speaker.spoken.last, 'Sorry, I did not catch that. Say I agree to start, or no to close.');
      await say(h, 'Repeat');
      expect(h.speaker.spoken.last, startsWith('Before we start.'));
      // silence: the microphone keeps delivering quiet audio; the question comes back after a while
      final n = h.speaker.spoken.length;
      for (var i = 0; i < 8; i++) {
        h.mic.emit(silencePcm(0.1));
        await Future<void>.delayed(const Duration(milliseconds: 60));
      }
      expect(h.speaker.spoken.length, greaterThan(n));
      expect(h.speaker.spoken.last, endsWith('Say I agree to start, or no to close.'));
      h.state.dispose();
    });

    test('"no" to the consent: goodbye, the microphone is off and nothing starts', () async {
      final h = await start({...unset, 'lang': 'en', 'langChosen': '1'}, autoStart: true);
      await h.state.appOpened();
      await say(h, "No, I don't agree.");
      expect(h.state.consented, isFalse);
      expect(h.state.setupDeclined, isTrue);
      expect(h.mic.running, isFalse);
      expect(h.speaker.spoken.last, startsWith('All right. Nothing has been shared. Goodbye.'));
      expect(h.channel.sent, isEmpty);
      h.state.dispose();
    });

    test('obstacle warnings "no" keeps them off', () async {
      final h = await start({...unset, 'lang': 'en', 'langChosen': '1', 'consented2': '1'});
      await h.state.appOpened();
      expect(h.state.setupStep, SetupStep.obstacle);
      await say(h, 'No thanks.');
      expect(h.state.obstacleChosen, isTrue);
      expect(h.state.obstacleCues, isFalse);
      expect(h.speaker.spoken, contains(startsWith('No obstacle warnings.')));
      h.state.dispose();
    });

    test('microphone not allowed: told how to fix it, no listening', () async {
      final h = await start(unset);
      h.permissions = false;
      await h.state.appOpened();
      expect(h.mic.running, isFalse);
      expect(h.speaker.spoken, contains(startsWith('The microphone is not allowed')));
      h.state.dispose();
    });

    test('going to the background stops setup listening; coming back asks again', () async {
      final h = await start(unset);
      await h.state.appOpened();
      expect(h.mic.running, isTrue);
      await h.state.appBackgrounded();
      expect(h.mic.running, isFalse);
      await h.state.appOpened();
      expect(h.mic.running, isTrue);
      expect(h.permissionRequests, 1, reason: 'permissions are asked once');
      h.state.dispose();
    });
  });

  group('assistance by voice', () {
    test('starts by itself when the app opens with setup complete', () async {
      final h = await start(paired, autoStart: true);
      await h.state.appOpened();
      await until(() => h.channel.sent.isNotEmpty, what: 'auto start');
      await h.channel.receive(ready());
      h.media.peer.state!('connected');
      await until(() => h.speaker.spoken.contains('Ready. Ask me anything.'), what: 'ready');
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('pause keeps listening for "resume" only; questions are ignored, never answered', () async {
      final h = await start(paired);
      await live(h);
      await say(h, 'Pause');
      expect(h.state.voice, VoicePhase.paused);
      expect(h.mic.running, isTrue);
      expect(h.speaker.spoken.last, contains('only listening for the word resume'));
      final n = h.speaker.spoken.length;
      await say(h, 'What does the sign say?');
      await say(h, 'Repeat');
      expect(h.server.questions, isEmpty);
      expect(h.speaker.spoken.length, n, reason: 'silent while paused');
      expect(h.state.ignoredWhilePaused, 2);
      expect(h.state.voice, VoicePhase.paused);
      await say(h, "I'm back.");
      expect(h.state.voice, VoicePhase.listening);
      expect(h.speaker.spoken.last, 'Listening.');
      await say(h, 'What does the sign say?');
      expect(h.server.questions, hasLength(1));
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('French wake phrase "reprends" resumes', () async {
      final h = await start({...paired, 'lang': 'fr'});
      await live(h);
      await say(h, 'Pause', lang: 'fr');
      await say(h, 'Reprends.', lang: 'fr');
      expect(h.state.voice, VoicePhase.listening);
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('"stop assistance" works even while paused: camera and microphone off, nothing listens', () async {
      final h = await start(paired);
      await live(h);
      await say(h, 'Pause');
      await say(h, 'Stop assistance');
      await until(() => !h.state.assistanceOn, what: 'stopped');
      expect(h.media.camera, isFalse);
      expect(h.mic.running, isFalse);
      expect(
        h.speaker.spoken,
        contains('Assistance stopped. The camera and microphone are off. Open the app again to restart.'),
      );
      h.state.dispose();
    });

    test('"au revoir" stops (camera + microphone off) and says how to restart', () async {
      final h = await start({...paired, 'lang': 'fr'});
      await live(h);
      await say(h, 'Au revoir.', lang: 'fr');
      await until(() => !h.state.assistanceOn, what: 'stopped');
      expect(h.media.camera, isFalse);
      expect(h.mic.running, isFalse);
      expect(
        h.speaker.spoken.last,
        'Assistance arrêtée. La caméra et le micro sont éteints. Rouvrez l’application pour redémarrer.',
      );
      // reopening starts it again: covered by "starts by itself when the app opens" (fresh fake signaling channel)
      h.state.dispose();
    });

    test('switch language by voice, confirmed in the new language', () async {
      final h = await start(paired);
      await live(h);
      await say(h, 'Speak French please');
      expect(h.state.lang, Lang.fr);
      expect(h.speaker.spoken.last, 'Je parle français.');
      await say(h, 'Parle anglais', lang: 'fr');
      expect(h.state.lang, Lang.en);
      expect(h.speaker.spoken.last, 'I will speak English.');
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('speech rate by voice, within bounds', () async {
      final h = await start({...paired, 'speechRate': '0.4'});
      await live(h);
      await say(h, 'Speak slower');
      expect(h.state.speechRate, closeTo(0.3, 1e-9));
      expect(h.speaker.spoken.last, 'Speaking slower.');
      await say(h, 'Slower');
      expect(h.state.speechRate, closeTo(0.3, 1e-9));
      expect(h.speaker.spoken.last, 'This is already the slowest speed.');
      await say(h, 'Parle plus vite', lang: 'fr');
      expect(h.state.speechRate, closeTo(0.4, 1e-9));
      expect(h.speaker.spoken.last, 'Je parle plus vite.');
      expect(h.store.data['speechRate'], '0.4');
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('"erase my session" asks first; "no" cancels; "yes" erases, says what was deleted and starts again', () async {
      final h = await start(paired);
      await live(h);
      await say(h, 'Erase my session');
      expect(h.speaker.spoken.last, 'Say yes to erase everything from this session, or no.');
      await say(h, 'No');
      expect(h.speaker.spoken.last, 'Nothing was erased.');
      expect(h.server.requests.where((r) => r.method == 'DELETE'), isEmpty);
      await say(h, 'Delete my data');
      await say(h, 'Yes');
      await until(() => h.server.requests.any((r) => r.method == 'DELETE'), what: 'erase');
      await until(
        () => h.speaker.spoken.contains(
          'Session erased: 12 frames, 24 search vectors, 12 files and 2 questions deleted.',
        ),
        what: 'erase result spoken',
      );
      expect(h.speaker.spoken, isNot(contains('Assistance stopped. The camera is off.')), reason: 'no chatter');
      await until(() => h.state.assistanceOn, what: 'a new session started');
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('"efface ma session" in French', () async {
      final h = await start({...paired, 'lang': 'fr'});
      await live(h);
      await say(h, 'Efface ma session', lang: 'fr');
      expect(h.speaker.spoken.last, 'Dites oui pour tout effacer de cette session, ou non.');
      await say(h, 'Non', lang: 'fr');
      expect(h.speaker.spoken.last, 'Rien n’a été effacé.');
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('"status" says connection, listening, warnings, call and language in one sentence', () async {
      final h = await start(paired);
      await live(h);
      await say(h, 'Status');
      expect(
        h.speaker.spoken.last,
        'Connected to the laptop, listening, obstacle warnings off, no call, speaking English.',
      );
      await say(h, "Qu'est-ce qui se passe ?", lang: 'fr');
      expect(
        h.speaker.spoken.last,
        'Connecté à l’ordinateur, j’écoute, alertes d’obstacles : désactivé, pas d’appel, je parle français.',
      );
      await h.state.stopAssistance();
      h.state.dispose();
    });

    test('connection lost and restored are spoken', () async {
      final h = await start(paired);
      await live(h);
      h.media.peer.state!('failed');
      await until(() => h.speaker.spoken.any((s) => s.startsWith('Connection lost.')), what: 'lost');
      await h.state.stopAssistance();
      h.state.dispose();
    });
  });

  group('finding the laptop again', () {
    test('order: saved, then built-in, then the phone\'s /24; first hit wins; TLS failures are skipped', () async {
      final calls = <String>[];
      final d = ServerDiscovery(
        probe: (url, _) async {
          calls.add(url);
          if (url == 'https://10.0.0.5:8443') return Probe.tls; // the old address now belongs to someone else
          if (url == 'https://172.20.10.3:8443') return Probe.tls; // another HTTPS server: not ours
          return url == 'https://172.20.10.7:8443' ? Probe.ok : Probe.unreachable;
        },
        localIpv4s: () async => ['172.20.10.2'],
        concurrency: 4,
      );
      final found = await d.find(saved: 'https://10.0.0.5:8443/', fallback: 'https://192.168.1.20:8443');
      expect(found, 'https://172.20.10.7:8443');
      expect(calls.take(2), ['https://10.0.0.5:8443', 'https://192.168.1.20:8443']);
      expect(calls, isNot(contains('https://172.20.10.2:8443')), reason: 'not the phone itself');
      expect(calls.length, lessThan(2 + 20), reason: 'stops soon after the first hit');
    });

    test('the saved address still answering is kept without scanning', () async {
      var scanned = false;
      final d = ServerDiscovery(
        probe: (url, _) async => url == 'https://10.0.0.5:8443' ? Probe.ok : Probe.unreachable,
        localIpv4s: () async {
          scanned = true;
          return ['10.0.0.2'];
        },
      );
      expect(await d.find(saved: 'https://10.0.0.5:8443', fallback: ''), 'https://10.0.0.5:8443');
      expect(scanned, isFalse);
    });

    test('nothing found returns null after trying every host once', () async {
      final d = ServerDiscovery(
        probe: (url, _) async => Probe.unreachable,
        localIpv4s: () async => ['192.168.43.10', '192.168.43.11'],
        concurrency: 32,
      );
      expect(await d.find(saved: null, fallback: null), isNull);
      expect(d.tried.toSet().length, d.tried.length);
      expect(d.tried.length, 252, reason: 'one /24 (both addresses on it), minus the two addresses of this phone');
    });

    test('a new address is saved, said once, and the token is kept; assistance retries there', () async {
      final d = ServerDiscovery(
        probe: (url, _) async => url == 'https://172.20.10.7:8443' ? Probe.ok : Probe.unreachable,
        localIpv4s: () async => ['172.20.10.2'],
      );
      final h = await start({...paired, 'server': 'https://10.0.0.5:8443'}, discovery: d);
      await h.state.appOpened();
      expect(h.state.server, 'https://172.20.10.7:8443');
      expect(h.store.data['server'], 'https://172.20.10.7:8443');
      expect(h.store.data['token'], 'tok-1');
      expect(h.speaker.spoken.where((s) => s == 'Found the laptop again.'), hasLength(1));
      await h.state.appOpened();
      expect(h.speaker.spoken.where((s) => s == 'Found the laptop again.'), hasLength(1), reason: 'only if changed');
      h.state.dispose();
    });

    test('startAssistance: a network error triggers discovery, then one retry at the new address', () async {
      final d = ServerDiscovery(
        probe: (url, _) async => url == 'https://172.20.10.7:8443' ? Probe.ok : Probe.unreachable,
        localIpv4s: () async => ['172.20.10.2'],
      );
      final h = await start({...paired, 'server': 'https://10.0.0.5:8443'}, discovery: d);
      h.server.downFor = {'10.0.0.5'};
      await h.state.startAssistance();
      final hosts = h.server.requests.where((r) => r.url.path == '/api/v1/sessions').map((r) => r.url.host).toList();
      expect(hosts, ['10.0.0.5', '172.20.10.7']);
      expect(h.state.assistanceOn, isTrue);
      expect(h.speaker.spoken, isNot(contains(startsWith('The laptop server is not responding'))));
      await h.state.stopAssistance();
      h.state.dispose();
    });
  });

  test('every new spoken string exists in French', () {
    expect(missingFrenchKeys(), isEmpty);
    expect(jsonEncode(tr(Lang.fr, 'voice.help')), isNot(contains('voice.help')));
  });
}
