import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:world_out_loud/src/app_state.dart';
import 'package:world_out_loud/src/l10n.dart';
import 'package:world_out_loud/src/rtc/rtc_controller.dart';
import 'package:world_out_loud/src/speech.dart';
import 'package:world_out_loud/src/sensing.dart';
import 'package:world_out_loud/src/voice.dart';

class FakeChannel implements SignalChannel {
  final _in = StreamController<String>();
  final List<Map<String, dynamic>> sent = [];
  @override
  int? closeCode;
  bool closed = false;

  @override
  Stream<String> get messages => _in.stream;

  @override
  void send(String data) => sent.add(jsonDecode(data) as Map<String, dynamic>);

  /// Server -> phone message.
  Future<void> receive(Map<String, dynamic> m) async {
    _in.add(jsonEncode(m));
    await pump();
  }

  /// Server closes the socket with [code].
  Future<void> serverClose(int code) async {
    closeCode = code;
    await _in.close();
    await pump();
  }

  @override
  Future<void> close([int? code, String? reason]) async {
    closed = true;
    closeCode ??= code;
    if (!_in.isClosed) await _in.close();
  }

  List<Map<String, dynamic>> ofType(String t) => sent.where((m) => m['type'] == t).toList();
}

class FakePeer implements PeerHandle {
  void Function(Map<String, dynamic>)? cand;
  void Function(String)? state;
  bool micAttached = false;
  bool micEnabled = true;
  bool remoteEnabled = false;
  double remoteVolume = 1;
  int attachCalls = 0;
  bool grantMic = true;
  bool closed = false;
  String? answer;

  @override
  set onCandidate(void Function(Map<String, dynamic> candidate)? f) => cand = f;
  @override
  set onConnectionState(void Function(String state)? f) => state = f;
  @override
  Future<String> createOffer() async => 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
  @override
  Future<void> setAnswer(String sdp) async => answer = sdp;
  @override
  Future<bool> attachCallMic() async {
    attachCalls++;
    if (!grantMic) return false;
    micAttached = true;
    return true;
  }

  @override
  Future<void> detachCallMic() async => micAttached = false;
  @override
  void setCallMicEnabled(bool enabled) => micEnabled = enabled;
  @override
  void setRemoteAudioEnabled(bool enabled) => remoteEnabled = enabled;
  @override
  void setRemoteVolume(double volume) => remoteVolume = volume;
  @override
  Future<void> close() async => closed = true;
}

class FakeMedia implements MediaEngine {
  bool camera = false;
  bool failCamera = false;
  bool speaker = false;
  final List<FakePeer> peers = [];
  FakePeer get peer => peers.last;

  @override
  bool get cameraOn => camera;
  @override
  Future<void> openCamera() async {
    if (failCamera) throw CameraError('denied');
    camera = true;
  }

  @override
  Future<void> closeCamera() async => camera = false;
  @override
  Future<PeerHandle> createPeer(List<Map<String, dynamic>> iceServers) async {
    final p = FakePeer();
    peers.add(p);
    return p;
  }

  @override
  Future<void> setSpeakerphone(bool on) async => speaker = on;
}

Future<void> pump() async {
  for (var i = 0; i < 10; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

Map<String, dynamic> ready({Map<String, dynamic>? call}) => {
  'type': 'ready',
  'role': 'phone',
  'ice_servers': <Object>[],
  'operator_name': 'your helper',
  'call': call ?? {'state': 'idle', 'initiator': null, 'last_end_reason': null},
};

Map<String, dynamic> callState(String state, [String? initiator, String? reason]) => {
  'type': 'call_state',
  'state': state,
  'initiator': initiator,
  'last_end_reason': reason,
};

class MemStore implements Store {
  MemStore([Map<String, String>? init]) : data = {...?init};
  final Map<String, String> data;
  @override
  Future<String?> read(String key) async => data[key];
  @override
  Future<void> write(String key, String? value) async => value == null ? data.remove(key) : data[key] = value;
}

class FakeSpeaker implements Speaker {
  final List<String> spoken = [];
  bool voice = true;
  bool _speaking = false;
  int stops = 0;

  /// When true, `speak` keeps "talking" until `stop()` (or [finish]) - to test interruption.
  bool hold = false;
  Completer<void>? _talk;
  void Function(bool)? _l;
  @override
  bool get speaking => _speaking;
  @override
  set onSpeakingChanged(void Function(bool speaking)? f) => _l = f;
  @override
  Future<bool> hasVoice(Lang lang) async => voice;
  @override
  Future<void> speak(String text, Lang lang, {double rate = 0.5}) async {
    spoken.add(text);
    _speaking = true;
    _l?.call(true);
    if (hold) {
      _talk = Completer<void>();
      await _talk!.future;
    }
    _speaking = false;
    _l?.call(false);
  }

  void finish() {
    final t = _talk;
    _talk = null;
    if (t != null && !t.isCompleted) t.complete();
  }

  @override
  Future<void> stop() async {
    stops++;
    finish();
    _speaking = false;
  }
}

/// Microphone double: the test pushes PCM (16 kHz mono, 16-bit LE) as if someone spoke near the phone.
class FakeMic implements MicStream {
  bool permission = true;
  bool running = false;
  int starts = 0;
  StreamController<Uint8List>? _c;

  @override
  Future<bool> hasPermission() async => permission;

  @override
  Future<Stream<Uint8List>> start() async {
    starts++;
    running = true;
    _c = StreamController<Uint8List>();
    return _c!.stream;
  }

  @override
  Future<void> stop() async {
    running = false;
    final c = _c;
    _c = null;
    await c?.close();
  }

  void emit(Uint8List pcm) => _c?.add(pcm);

  /// Silence, a voiced stretch, then enough silence for the detector to close the utterance.
  Future<void> say({double seconds = 0.8, int amplitude = 8000}) async {
    emit(silencePcm(0.4));
    emit(tonePcm(seconds, amplitude: amplitude));
    emit(silencePcm(1.0));
    await pump();
  }
}

Uint8List silencePcm(double seconds, {int sampleRate = 16000}) => Uint8List((seconds * sampleRate).round() * 2);

/// A 220 Hz tone stands in for a voice (the detector is energy based; real speech is tested on the phone).
Uint8List tonePcm(double seconds, {int amplitude = 8000, double hz = 220, int sampleRate = 16000}) {
  final n = (seconds * sampleRate).round();
  final b = ByteData(n * 2);
  for (var i = 0; i < n; i++) {
    b.setInt16(i * 2, (amplitude * sin(2 * pi * hz * i / sampleRate)).round(), Endian.little);
  }
  return b.buffer.asUint8List();
}

/// Phone sensors double: the test pushes events and sets a position / place / heading.
class FakeSensors implements Sensors {
  final _c = StreamController<SenseEvent>.broadcast();
  bool permission = true;

  /// the phone's own Location switch, and whether the user accepts Android's "Turn on location?" dialog
  bool serviceOn = true;
  bool acceptService = true;
  int serviceRequests = 0;
  bool started = false;
  GeoFix? fix = GeoFix(33.8938, 35.5018, 8, DateTime.now());
  Place? place = Place(street: 'Rue Hamra', area: 'Ras Beirut', city: 'Beirut');
  @override
  double? heading = 45;
  @override
  int steps = 0;
  @override
  GeoFix? lastFix;
  void emit(SenseEvent e) => _c.add(e);
  @override
  Stream<SenseEvent> get events => _c.stream;
  @override
  Future<Capabilities> capabilities() async => Capabilities(gps: true, compass: true, barometer: true, gyro: true);
  @override
  Future<void> start({required bool location}) async => started = true;
  @override
  Future<void> stop() async => started = false;
  @override
  Future<LocationReady> prepareLocation({bool request = true}) async {
    if (!serviceOn) {
      if (!request) return LocationReady.serviceOff;
      serviceRequests++;
      if (!acceptService) return LocationReady.serviceOff;
      serviceOn = true;
    }
    return permission ? LocationReady.ok : LocationReady.denied;
  }

  @override
  Future<bool> enableLocation({bool request = true}) async =>
      await prepareLocation(request: request) == LocationReady.ok;
  @override
  void disableLocation() {}
  @override
  Future<GeoFix?> currentFix() async => permission && serviceOn ? fix : null;
  @override
  Future<Place?> placeOf(GeoFix fix, Lang lang) async => place;
}
