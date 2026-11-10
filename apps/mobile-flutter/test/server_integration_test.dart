/// Runs the app's REAL network code (TLS trust with the bundled local CA, REST API, WSS signaling) against a
/// running backend over HTTPS. Skipped unless WOL_IT_SERVER is set, e.g.
///   WOL_IT_SERVER=https://127.0.0.1:8446 WOL_IT_ADMIN=devpass WOL_IT_CA=../../certs/share/WorldOutLoud-LocalDevCA.crt \
///   flutter test test/server_integration_test.dart
/// The WebRTC media path needs flutter_webrtc on a phone and is NOT covered here.
@TestOn('vm')
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:world_out_loud/src/net/api.dart';
import 'package:world_out_loud/src/rtc/webrtc_media.dart' show IoSignalChannel;

final server = Platform.environment['WOL_IT_SERVER'];
final adminPw = Platform.environment['WOL_IT_ADMIN'] ?? 'devpass';
final caPath = Platform.environment['WOL_IT_CA'];

void main() {
  final skip = server == null ? 'set WOL_IT_SERVER to run against a live backend' : null;

  late SecurityContext ctx;
  setUpAll(() {
    if (skip != null) return;
    ctx = buildSecurityContext(caPath == null ? null : File(caPath!).readAsBytesSync());
  });

  Future<String> pairingCode() async {
    final c = buildHttpClient(ctx);
    Future<Map<String, dynamic>> post(String path, Map<String, dynamic>? body, [String? token]) async {
      final req = await c.postUrl(Uri.parse('$server$path'));
      req.headers.contentType = ContentType.json;
      if (token != null) req.headers.set('Authorization', 'Bearer $token');
      if (body != null) req.write(jsonEncode(body));
      final res = await req.close();
      return jsonDecode(await res.transform(utf8.decoder).join()) as Map<String, dynamic>;
    }

    final admin = (await post('/api/v1/auth/login', {'password': adminPw}))['token'] as String;
    final code = (await post('/api/v1/devices/pairing-codes', null, admin))['code'] as String;
    c.close();
    return code;
  }

  test('TLS is verified: without the bundled CA the laptop certificate is rejected', () async {
    final api = Api.secure(baseUrl: server!, ctx: buildSecurityContext(null));
    await expectLater(
      api.pair('000000', 'x'),
      throwsA(isA<ApiException>().having((e) => e.kind, 'kind', ApiErrorKind.tls)),
    );
    api.close();
  }, skip: skip);

  test('pair -> session -> WSS signaling ready -> call needs a helper -> text question -> erase', () async {
    final code = await pairingCode();
    final anon = Api.secure(baseUrl: server!, ctx: ctx);
    await expectLater(anon.pair('000000', 'Integration phone'), throwsA(isA<ApiException>()));
    final token = await anon.pair(code, 'Integration phone');
    anon.close();
    expect(token, isNotEmpty);

    final api = Api.secure(baseUrl: server!, ctx: ctx, token: token);
    final session = await api.createSession('en');
    expect(session.id, isNotEmpty);

    // signaling over WSS with the same TLS trust; token in the first message
    final ch = await IoSignalChannel.connect(api.signalingUri(), buildHttpClient(ctx));
    final msgs = StreamIterator(ch.messages.map((m) => jsonDecode(m) as Map<String, dynamic>));
    Future<Map<String, dynamic>> next(String type) async {
      while (await msgs.moveNext().timeout(const Duration(seconds: 10))) {
        if (msgs.current['type'] == type) return msgs.current;
      }
      throw StateError('socket closed before $type');
    }

    ch.send(jsonEncode({'token': token, 'session_id': session.id}));
    final ready = await next('ready');
    expect(ready['role'], 'phone');
    expect(ready['call']['state'], 'idle');
    ch.send(jsonEncode({'type': 'call_request'}));
    final err = await next('error');
    expect(err['code'], 'call_not_allowed'); // no helper at the dashboard
    ch.send(jsonEncode({'type': 'ping', 't': 1}));
    expect((await next('pong'))['t'], 1);
    await ch.close(1000);

    final a = await api.ask(session.id, 'What does the sign say?', 'en', voice: false);
    expect(a.text, isNotEmpty);
    expect(a.abstained, isTrue, reason: 'no frames yet: the server must say it is not sure, not invent a sign');

    final d = await api.eraseSession(session.id);
    expect(d.queries, greaterThanOrEqualTo(1));
    await expectLater(api.eraseSession(session.id), throwsA(isA<ApiException>()));
    await api.unpairSelf();
    api.close();
  }, skip: skip);
}
