import 'dart:async';
import 'dart:io';

import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:web_socket_channel/io.dart';

import '../audio_route.dart';
import 'rtc_controller.dart';

/// Camera constraints: back camera, 720p at up to 15 fps, NO audio (ambient sound is never streamed).
const Map<String, dynamic> cameraConstraints = {
  'audio': false,
  'video': {'facingMode': 'environment', 'width': 1280, 'height': 720, 'frameRate': 15},
};

/// Call microphone (opened only after the user's consent): echo cancellation for loudspeaker calls.
const Map<String, dynamic> callMicConstraints = {
  'audio': {'echoCancellation': true, 'noiseSuppression': true, 'autoGainControl': true},
  'video': false,
};

class WebRtcMediaEngine implements MediaEngine {
  MediaStream? _camera;
  MediaStream? get cameraStream => _camera;

  @override
  bool get cameraOn => _camera != null;

  @override
  Future<void> openCamera() async {
    if (_camera != null) return;
    try {
      _camera = await navigator.mediaDevices.getUserMedia(cameraConstraints);
    } catch (e) {
      final m = '$e'.toLowerCase();
      throw CameraError(
        m.contains('permission') || m.contains('denied')
            ? 'denied'
            : (m.contains('in use') || m.contains('busy'))
            ? 'in-use'
            : 'unknown',
      );
    }
    if (_camera!.getVideoTracks().isEmpty) {
      await closeCamera();
      throw CameraError('not-found');
    }
  }

  @override
  Future<void> closeCamera() async {
    final s = _camera;
    _camera = null;
    if (s == null) return;
    for (final t in s.getTracks()) {
      await t.stop();
    }
    await s.dispose();
  }

  @override
  Future<PeerHandle> createPeer(List<Map<String, dynamic>> iceServers) async {
    final cam = _camera;
    if (cam == null) throw StateError('camera is off');
    final pc = await createPeerConnection({'iceServers': iceServers, 'sdpSemantics': 'unified-plan'});
    final videoSender = await pc.addTrack(cam.getVideoTracks().first, cam);
    // audio transceiver WITHOUT a track: receives the helper's voice; our mic is attached only after consent
    final audioTx = await pc.addTransceiver(
      kind: RTCRtpMediaType.RTCRtpMediaTypeAudio,
      init: RTCRtpTransceiverInit(direction: TransceiverDirection.SendRecv),
    );
    return _WebRtcPeer(pc, audioTx, videoSender);
  }

  @override
  Future<void> setSpeakerphone(bool on) async {
    try {
      await Helper.setSpeakerphoneOn(on);
    } catch (_) {
      // not supported on this device: earpiece / default route stays
    }
    // the plugin's own switch is ignored on some phones (Samsung, Android 12+): ask Android directly
    if (on) await routeToLoudspeaker();
  }
}

class _WebRtcPeer implements PeerHandle {
  _WebRtcPeer(this._pc, this._audioTx, this._videoSender) {
    _pc.onIceCandidate = (c) {
      if (c.candidate == null) return;
      _onCandidate?.call({'candidate': c.candidate, 'sdpMid': c.sdpMid, 'sdpMLineIndex': c.sdpMLineIndex});
    };
    _pc.onConnectionState = (s) => _onState?.call(_stateName(s));
    _pc.onTrack = (e) {
      if (e.track.kind == 'audio') {
        _remoteAudio.add(e.track);
        e.track.enabled = _remoteEnabled;
      }
    };
  }

  final RTCPeerConnection _pc;
  final RTCRtpTransceiver _audioTx;
  final RTCRtpSender _videoSender;
  final List<MediaStreamTrack> _remoteAudio = [];
  MediaStream? _mic;
  bool _remoteEnabled = false;
  void Function(Map<String, dynamic>)? _onCandidate;
  void Function(String)? _onState;

  static String _stateName(RTCPeerConnectionState s) => switch (s) {
    RTCPeerConnectionState.RTCPeerConnectionStateConnected => 'connected',
    RTCPeerConnectionState.RTCPeerConnectionStateConnecting => 'connecting',
    RTCPeerConnectionState.RTCPeerConnectionStateDisconnected => 'disconnected',
    RTCPeerConnectionState.RTCPeerConnectionStateFailed => 'failed',
    RTCPeerConnectionState.RTCPeerConnectionStateClosed => 'closed',
    _ => 'new',
  };

  @override
  set onCandidate(void Function(Map<String, dynamic> candidate)? f) => _onCandidate = f;

  @override
  set onConnectionState(void Function(String state)? f) => _onState = f;

  @override
  Future<String> createOffer() async {
    final offer = await _pc.createOffer({});
    await _pc.setLocalDescription(offer);
    unawaited(_capVideo());
    final local = await _pc.getLocalDescription();
    return local?.sdp ?? offer.sdp!;
  }

  /// Bitrate / frame-rate cap (the server samples 2 fps and relays at most 15 fps).
  Future<void> _capVideo() async {
    try {
      final p = _videoSender.parameters;
      final enc = p.encodings;
      if (enc == null || enc.isEmpty) return;
      enc.first
        ..maxBitrate = 900000
        ..maxFramerate = 15;
      await _videoSender.setParameters(p);
    } catch (_) {}
  }

  @override
  Future<void> setAnswer(String sdp) => _pc.setRemoteDescription(RTCSessionDescription(sdp, 'answer'));

  @override
  Future<bool> attachCallMic() async {
    if (_mic != null) return true;
    try {
      _mic = await navigator.mediaDevices.getUserMedia(callMicConstraints);
    } catch (_) {
      return false;
    }
    final tracks = _mic!.getAudioTracks();
    if (tracks.isEmpty) return false;
    await _audioTx.sender.replaceTrack(tracks.first);
    return true;
  }

  @override
  Future<void> detachCallMic() async {
    final s = _mic;
    _mic = null;
    try {
      await _audioTx.sender.replaceTrack(null);
    } catch (_) {}
    if (s != null) {
      for (final t in s.getTracks()) {
        await t.stop();
      }
      await s.dispose();
    }
  }

  @override
  void setCallMicEnabled(bool enabled) {
    for (final t in _mic?.getAudioTracks() ?? const <MediaStreamTrack>[]) {
      t.enabled = enabled;
    }
  }

  @override
  void setRemoteAudioEnabled(bool enabled) {
    _remoteEnabled = enabled;
    for (final t in _remoteAudio) {
      t.enabled = enabled;
    }
  }

  @override
  void setRemoteVolume(double volume) {
    for (final t in _remoteAudio) {
      unawaited(Helper.setVolume(volume, t).catchError((Object _) {}));
    }
  }

  @override
  Future<void> close() async {
    await detachCallMic();
    _remoteAudio.clear();
    await _pc.close();
  }
}

/// WSS signaling over dart:io with the app's TLS trust (system roots + bundled laptop CA).
class IoSignalChannel implements SignalChannel {
  IoSignalChannel._(this._ch) {
    _sub = _ch.stream.listen(
      (m) {
        if (m is String) _out.add(m);
      },
      onDone: () => _out.close(),
      onError: (Object _) => _out.close(),
      cancelOnError: true,
    );
  }

  static Future<IoSignalChannel> connect(Uri uri, HttpClient client) async {
    final ch = IOWebSocketChannel.connect(uri, customClient: client, pingInterval: const Duration(seconds: 20));
    await ch.ready.timeout(const Duration(seconds: 10));
    return IoSignalChannel._(ch);
  }

  final IOWebSocketChannel _ch;
  final _out = StreamController<String>();
  StreamSubscription<dynamic>? _sub;

  @override
  Stream<String> get messages => _out.stream;

  @override
  void send(String data) => _ch.sink.add(data);

  @override
  Future<void> close([int? code, String? reason]) async {
    await _ch.sink.close(code, reason);
    await _sub?.cancel();
    if (!_out.isClosed) await _out.close();
  }

  @override
  int? get closeCode => _ch.closeCode;
}
