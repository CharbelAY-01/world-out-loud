/// Finding the laptop again when its address changed (a new hotspot / Wi-Fi gives it a new IP).
///
/// Order: the saved address, then the address built into the app, then every host of the phone's own IPv4 /24
/// network(s) on the server port. A candidate counts only if `GET /health` answers `{"status": "ok", "version": ...}`
/// over TLS verified with the SAME security context as the app (bundled local CA): any other HTTPS server on the
/// network fails the handshake and is simply skipped. The device token is kept (it is the same server).
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

/// What one health probe found.
enum Probe { ok, notOurs, unreachable, tls }

typedef HealthProbe = Future<Probe> Function(String baseUrl, Duration timeout);

class ServerDiscovery {
  ServerDiscovery({
    required this.probe,
    required this.localIpv4s,
    this.port = 8443,
    this.timeout = const Duration(milliseconds: 800),
    this.concurrency = 32,
  });

  final HealthProbe probe;

  /// The phone's own IPv4 addresses (non-loopback, cellular-looking interfaces left out).
  final Future<List<String>> Function() localIpv4s;
  final int port;
  final Duration timeout;
  final int concurrency;

  /// Candidates tried, in order (for tests and logs).
  final List<String> tried = [];

  static String _norm(String u) => u.trim().replaceAll(RegExp(r'/+$'), '');

  /// Returns the first working server URL, or null.
  Future<String?> find({String? saved, String? fallback}) async {
    tried.clear();
    final direct = <String>[];
    for (final u in [saved, fallback]) {
      if (u != null && u.trim().isNotEmpty && !direct.contains(_norm(u))) direct.add(_norm(u));
    }
    for (final u in direct) {
      tried.add(u);
      if (await _safeProbe(u) == Probe.ok) return u;
    }
    final mine = await localIpv4s();
    final hosts = <String>[];
    for (final ip in mine) {
      final parts = ip.split('.');
      if (parts.length != 4) continue;
      final prefix = parts.take(3).join('.');
      for (var i = 1; i <= 254; i++) {
        final h = '$prefix.$i';
        if (mine.contains(h)) continue; // never this phone itself
        final url = 'https://$h:$port';
        if (!direct.contains(url) && !hosts.contains(url)) hosts.add(url);
      }
    }
    return _scan(hosts);
  }

  Future<Probe> _safeProbe(String url) async {
    try {
      return await probe(url, timeout).timeout(timeout * 2, onTimeout: () => Probe.unreachable);
    } catch (_) {
      return Probe.unreachable;
    }
  }

  Future<String?> _scan(List<String> hosts) async {
    if (hosts.isEmpty) return null;
    final found = Completer<String?>();
    var next = 0, running = 0;
    void pump() {
      while (!found.isCompleted && running < concurrency && next < hosts.length) {
        final url = hosts[next++];
        running++;
        tried.add(url);
        unawaited(
          _safeProbe(url).then((r) {
            running--;
            if (found.isCompleted) return;
            if (r == Probe.ok) {
              found.complete(url); // first hit wins; the rest are not started
            } else if (next >= hosts.length && running == 0) {
              found.complete(null);
            } else {
              pump();
            }
          }),
        );
      }
    }

    pump();
    return found.future;
  }
}

/// Real probe: HTTPS `GET /health` with the app's security context (bundled CA, certificate checks ON).
HealthProbe httpsHealthProbe(SecurityContext ctx) => (String baseUrl, Duration timeout) async {
  final client = HttpClient(context: ctx)..connectionTimeout = timeout;
  try {
    final req = await client.getUrl(Uri.parse('$baseUrl/health')).timeout(timeout);
    final res = await req.close().timeout(timeout);
    if (res.statusCode != 200) return Probe.notOurs;
    final body = await res.transform(utf8.decoder).join().timeout(timeout);
    final j = jsonDecode(body);
    return j is Map && j['status'] == 'ok' && j['version'] != null ? Probe.ok : Probe.notOurs;
  } on HandshakeException {
    return Probe.tls; // another server, or not signed by our CA: not ours
  } on TlsException {
    return Probe.tls;
  } on FormatException {
    return Probe.notOurs;
  } catch (_) {
    return Probe.unreachable;
  } finally {
    client.close(force: true);
  }
};

/// Interface names Android uses for mobile data (never where the laptop is).
final _cellular = RegExp(r'^(rmnet|ccmni|pdp|wwan|radio|cell|v4-rmnet|clat)', caseSensitive: false);

/// The phone's own IPv4 addresses on Wi-Fi / hotspot / Ethernet.
Future<List<String>> localIpv4Addresses() async {
  try {
    final ifs = await NetworkInterface.list(type: InternetAddressType.IPv4, includeLoopback: false);
    return [
      for (final i in ifs)
        if (!_cellular.hasMatch(i.name))
          for (final a in i.addresses)
            if (!a.isLoopback && !a.isLinkLocal) a.address,
    ];
  } catch (_) {
    return const [];
  }
}
