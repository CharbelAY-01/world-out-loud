import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:http_parser/http_parser.dart' show MediaType;

/// Default laptop address, baked in at build time by scripts/windows/build-android.ps1
/// (`--dart-define=WOL_SERVER=https://<lan-ip>:8443`). The user can change it on the pairing screen.
const String defaultServer = String.fromEnvironment('WOL_SERVER', defaultValue: '');

/// TLS trust: the system roots PLUS the laptop's local development CA (public certificate only), bundled into the
/// app at build time. This is why the phone does not need the CA installed in Android settings. Certificate
/// checks stay ON: an untrusted or wrong certificate fails the connection; there is no "accept anyway".
SecurityContext buildSecurityContext(List<int>? caPem) {
  final ctx = SecurityContext(withTrustedRoots: true);
  if (caPem != null && caPem.isNotEmpty) ctx.setTrustedCertificatesBytes(caPem);
  return ctx;
}

HttpClient buildHttpClient(SecurityContext ctx) => HttpClient(context: ctx)
  ..connectionTimeout = const Duration(seconds: 8)
  ..idleTimeout = const Duration(seconds: 15);

enum ApiErrorKind { network, tls, auth, notFound, conflict, rateLimited, invalid, server }

class ApiException implements Exception {
  ApiException(this.kind, this.message, [this.status]);
  final ApiErrorKind kind;
  final String message;
  final int? status;
  @override
  String toString() => 'ApiException($kind, $status, $message)';
}

class Session {
  Session(this.id, this.language, this.status);
  final String id;
  final String language;
  final String status;
  factory Session.fromJson(Map<String, dynamic> j) =>
      Session(j['id'] as String, (j['language'] ?? 'en') as String, (j['status'] ?? '') as String);
}

class Transcript {
  Transcript(this.text, this.asrMs, this.model, {this.noiseOnly = false, this.language, this.languageProbability});

  /// Language Whisper heard ("en" / "fr") when asked to detect it, and how sure it was.
  final String? language;
  final double? languageProbability;
  final String text;
  final double? asrMs;
  final String? model;

  /// The laptop found no usable speech (silence, noise, a known Whisper hallucination): ignore silently.
  final bool noiseOnly;
}

class Answer {
  Answer({
    required this.id,
    required this.text,
    required this.spokenText,
    required this.abstained,
    required this.mode,
    required this.language,
    this.navState,
  });
  final String id;
  final String text;
  final String spokenText;
  final bool abstained;
  final String mode;
  final String language;

  /// Walking answers only: short state ("open", "blocked:chair", "door_closed", ...) for keep-checking mode.
  final String? navState;
  factory Answer.fromJson(Map<String, dynamic> j) {
    String? nav;
    for (final r in (j['reasons'] as List? ?? const [])) {
      if (r is String && r.startsWith('nav_state:')) nav = r.substring('nav_state:'.length);
    }
    return Answer(
      id: (j['id'] ?? '') as String,
      text: (j['text'] ?? '') as String,
      spokenText: (j['spoken_text'] ?? j['text'] ?? '') as String,
      abstained: (j['abstained'] ?? false) as bool,
      mode: (j['mode'] ?? '') as String,
      language: (j['language'] ?? 'en') as String,
      navState: nav,
    );
  }
}

class Deletion {
  Deletion(this.frames, this.vectors, this.files, this.queries);
  final int frames, vectors, files, queries;
  factory Deletion.fromJson(Map<String, dynamic> j) {
    int n(String k) => (j[k] as num?)?.toInt() ?? 0;
    return Deletion(n('frames'), n('vectors'), n('files'), n('queries'));
  }
}

/// A pending "approve this phone" request (pairing without typing).
class PairRequest {
  PairRequest(this.id, this.secret, this.number, this.expiresIn);
  final String id, secret;

  /// Short confirmation number the phone says and the dashboard shows ("427").
  final String number;
  final Duration expiresIn;
}

class PairPoll {
  PairPoll(this.status, this.token);
  final String status; // pending | approved | denied
  final String? token;
}

/// REST client for the FastAPI server (`/api/v1`, same contract as packages/shared-types).
class Api {
  Api({required this.baseUrl, required http.Client client, this.token})
    : _client = client; // ignore: prefer_initializing_formals

  factory Api.secure({required String baseUrl, required SecurityContext ctx, String? token}) =>
      Api(baseUrl: baseUrl, client: IOClient(buildHttpClient(ctx)), token: token);

  final String baseUrl;
  final http.Client _client;
  String? token;

  Uri _u(String path) => Uri.parse('${baseUrl.replaceAll(RegExp(r'/+$'), '')}$path');

  Map<String, String> get _headers => {
    if (token != null) 'Authorization': 'Bearer $token',
    'Accept': 'application/json',
  };

  Future<dynamic> _send(Future<http.Response> Function() call, {Duration timeout = const Duration(seconds: 20)}) async {
    http.Response r;
    try {
      r = await call().timeout(timeout);
    } on HandshakeException catch (e) {
      throw ApiException(ApiErrorKind.tls, e.message);
    } on TlsException catch (e) {
      throw ApiException(ApiErrorKind.tls, e.message);
    } on SocketException catch (e) {
      throw ApiException(ApiErrorKind.network, e.message);
    } on TimeoutException {
      throw ApiException(ApiErrorKind.network, 'timeout');
    } on http.ClientException catch (e) {
      final m = e.message.toLowerCase();
      throw ApiException(
        m.contains('certificate') || m.contains('handshake') ? ApiErrorKind.tls : ApiErrorKind.network,
        e.message,
      );
    }
    if (r.statusCode == 204) return null;
    dynamic body;
    try {
      body = r.body.isEmpty ? null : jsonDecode(utf8.decode(r.bodyBytes));
    } catch (_) {
      body = null;
    }
    if (r.statusCode >= 200 && r.statusCode < 300) return body;
    final detail = body is Map && body['detail'] != null ? '${body['detail']}' : 'HTTP ${r.statusCode}';
    final kind = switch (r.statusCode) {
      401 || 403 => ApiErrorKind.auth,
      404 => ApiErrorKind.notFound,
      409 => ApiErrorKind.conflict,
      429 => ApiErrorKind.rateLimited,
      400 || 413 || 415 || 422 => ApiErrorKind.invalid,
      _ => ApiErrorKind.server,
    };
    throw ApiException(kind, detail, r.statusCode);
  }

  Future<Map<String, dynamic>> _json(String method, String path, [Object? body, Duration? timeout]) async {
    final h = {..._headers, if (body != null) 'Content-Type': 'application/json'};
    final b = body == null ? null : jsonEncode(body);
    final res = await _send(
      () => switch (method) {
        'GET' => _client.get(_u(path), headers: h),
        'POST' => _client.post(_u(path), headers: h, body: b),
        'PATCH' => _client.patch(_u(path), headers: h, body: b),
        'DELETE' => _client.delete(_u(path), headers: h),
        _ => throw ArgumentError(method),
      },
      timeout: timeout ?? const Duration(seconds: 20),
    );
    return res is Map<String, dynamic> ? res : <String, dynamic>{};
  }

  Future<bool> health() async {
    try {
      await _json('GET', '/health', null, const Duration(seconds: 6));
      return true;
    } on ApiException {
      return false;
    }
  }

  /// Pair with a 6-digit code from the dashboard. Returns the device token (kept in secure storage).
  Future<String> pair(String code, String name) async {
    final j = await _json('POST', '/api/v1/devices/pair', {'code': code, 'name': name});
    return j['token'] as String;
  }

  /// Ask to be paired by the helper (no typing): returns the request, its poll secret and the number to say.
  Future<PairRequest> requestPairing(String name) async {
    final j = await _json('POST', '/api/v1/devices/pair-requests', {'name': name});
    return PairRequest(
      j['request_id'] as String,
      j['poll_secret'] as String,
      (j['number'] ?? '') as String,
      Duration(seconds: (j['expires_in'] as num?)?.toInt() ?? 600),
    );
  }

  /// One poll: pending / approved (with the device token, delivered once) / denied. A 404 means expired.
  Future<PairPoll> pollPairing(PairRequest r) async {
    final res = await _send(
      () => _client.get(
        _u('/api/v1/devices/pair-requests/${Uri.encodeComponent(r.id)}'),
        headers: {..._headers, 'X-Poll-Secret': r.secret},
      ),
      timeout: const Duration(seconds: 10),
    );
    final j = res is Map<String, dynamic> ? res : <String, dynamic>{};
    return PairPoll((j['status'] ?? 'pending') as String, j['token'] as String?);
  }

  Future<void> unpairSelf() => _json('DELETE', '/api/v1/devices/me');

  Future<Session> createSession(String language, {bool proactive = false}) async => Session.fromJson(
    await _json('POST', '/api/v1/sessions', {
      'language': language,
      'proactive_enabled': proactive,
      'consent': true,
      'label': 'Android app',
    }),
  );

  /// Session settings changed during assistance: the opt-in proactive notices and/or the answer language.
  Future<void> updateSession(String id, {bool? proactive, String? language}) =>
      _json('PATCH', '/api/v1/sessions/$id', {'proactive_enabled': ?proactive, 'language': ?language});

  Future<void> endSession(String id) => _json('POST', '/api/v1/sessions/$id/end');

  Future<Deletion> eraseSession(String id) async => Deletion.fromJson(await _json('DELETE', '/api/v1/sessions/$id'));

  /// Upload a recorded question (AAC in an MP4/M4A container) for server-side Whisper.
  /// One hands-free utterance (16 kHz mono WAV, built in memory, never written to storage).
  Future<Transcript> transcribe(Uint8List wav, String language) async {
    final req = http.MultipartRequest('POST', _u('/api/v1/questions/transcribe'))
      ..headers.addAll(_headers)
      ..fields['language'] = language
      ..files.add(
        http.MultipartFile.fromBytes('audio', wav, filename: 'utterance.wav', contentType: MediaType('audio', 'wav')),
      );
    final j = await _send(
      () async => http.Response.fromStream(await _client.send(req)),
      timeout: const Duration(seconds: 60),
    ) as Map<String, dynamic>;
    return Transcript(
      (j['text'] ?? '') as String,
      (j['asr_ms'] as num?)?.toDouble(),
      j['model'] as String?,
      noiseOnly: j['noise_only'] == true,
      language: j['language'] as String?,
      languageProbability: (j['language_probability'] as num?)?.toDouble(),
    );
  }

  Future<Answer> ask(
    String sessionId,
    String text,
    String language, {
    required bool voice,
    double? asrMs,
    String? asrModel,
    bool guide = false,
  }) async => Answer.fromJson(
    await _json('POST', '/api/v1/questions', {
      'session_id': sessionId,
      'text': text,
      'language': language,
      'input_mode': guide ? 'guide' : (voice ? 'voice' : 'text'),
      if (voice) 'transcript_original': text,
      'asr_ms': asrMs,
      'asr_model': asrModel,
    }, const Duration(seconds: 130)),
  );

  Uri signalingUri() {
    final u = _u('/api/v1/rtc/signal');
    return u.replace(scheme: u.scheme == 'https' ? 'wss' : 'ws');
  }

  void close() => _client.close();
}
