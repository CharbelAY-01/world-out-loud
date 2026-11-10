import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:world_out_loud/src/app_state.dart';
import 'package:world_out_loud/src/l10n.dart';
import 'package:world_out_loud/src/rtc/rtc_controller.dart';
import 'package:world_out_loud/src/speech.dart';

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
    _speaking = false;
    _l?.call(false);
  }

  @override
  Future<void> stop() async => _speaking = false;
}

class FakeRecorder implements QuestionRecorder {
  bool permission = true;
  bool recording = false;
  File? file;
  @override
  Future<bool> hasPermission() async => permission;
  @override
  Future<void> start() async => recording = true;
  @override
  Future<File?> stop() async {
    recording = false;
    return file;
  }

  @override
  Future<void> cancel() async => recording = false;
}
