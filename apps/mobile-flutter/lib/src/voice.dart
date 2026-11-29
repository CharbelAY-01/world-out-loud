/// Hands-free voice mode: the microphone stays on while assistance runs, an on-phone voice-activity detector
/// cuts the stream into utterances, and only those short clips go to the laptop's Whisper (never a continuous
/// recording; clips are not stored). Background noise is rejected twice: here (energy + minimum speech length)
/// and on the laptop (Whisper no-speech score + known hallucinations, `noise_only`).
library;

import 'dart:async';
import 'dart:math';
import 'dart:typed_data';

import 'package:record/record.dart';

import 'audio_route.dart';
import 'l10n.dart';

// ---------------------------------------------------------------------------------------------- VAD

class VadConfig {
  const VadConfig({
    this.sampleRate = 16000,
    this.frameMs = 20,
    this.startMarginDb = 11,
    this.endMarginDb = 6,
    this.minAbsDb = -52,
    this.onsetMs = 120,
    this.hangoverMs = 750,
    this.preRollMs = 300,
    this.minSpeechMs = 350,
    this.maxUtteranceMs = 12000,
    this.calibrationMs = 300,
    this.floorWindowMs = 1500,
    this.floorWindowInSpeechMs = 4000,
  });
  final int sampleRate, frameMs;
  final double startMarginDb, endMarginDb, minAbsDb;
  final int onsetMs, hangoverMs, preRollMs, minSpeechMs, maxUtteranceMs;
  final int calibrationMs, floorWindowMs, floorWindowInSpeechMs;
  int get frameSamples => sampleRate * frameMs ~/ 1000;
}

/// Energy-based voice-activity detector with an adaptive noise floor (pure Dart, unit-tested).
///
/// The noise floor is the QUIETEST frame of the last [VadConfig.floorWindowMs] ("minimum statistics"), so a
/// steady background (traffic, a fan, an air conditioner) raises the floor within about a second instead of
/// being mistaken for endless speech; during speech a longer window is used so one long question is not cut.
/// Listening starts with [VadConfig.calibrationMs] of measuring only. Speech starts when the level stays
/// [VadConfig.startMarginDb] above the floor for [VadConfig.onsetMs]; it ends after [VadConfig.hangoverMs] below
/// floor + [VadConfig.endMarginDb]. Utterances with less than [VadConfig.minSpeechMs] of voiced audio (a cough,
/// a door) are dropped; none is longer than [VadConfig.maxUtteranceMs].
class Vad {
  Vad([this.cfg = const VadConfig()]);
  final VadConfig cfg;
  final _carry = <int>[];
  final _preRoll = <Int16List>[];
  final _utt = <Int16List>[];
  final _levels = <double>[]; // recent frame levels (dBFS), newest last
  int _seen = 0;
  bool inSpeech = false;
  int _loudRun = 0, _quietRun = 0, _voicedFrames = 0, _frames = 0;

  int _framesFor(int ms) => (ms / cfg.frameMs).ceil();

  /// Current background estimate (dBFS).
  double get floorDb {
    if (_levels.isEmpty) return -120;
    final n = min(_levels.length, _framesFor(inSpeech ? cfg.floorWindowInSpeechMs : cfg.floorWindowMs));
    var m = 0.0;
    for (var i = _levels.length - n; i < _levels.length; i++) {
      m = i == _levels.length - n ? _levels[i] : min(m, _levels[i]);
    }
    return m;
  }

  /// Level of one frame in dBFS.
  static double levelDb(Int16List f) {
    if (f.isEmpty) return -120;
    var sum = 0.0;
    for (final s in f) {
      sum += s * s;
    }
    final rms = sqrt(sum / f.length) / 32768.0;
    return rms <= 1e-9 ? -120 : 20 * log(rms) / ln10;
  }

  /// Forget a half-heard utterance (the level history is kept: it describes the room, not the speech).
  void reset() {
    _carry.clear();
    _preRoll.clear();
    _utt.clear();
    inSpeech = false;
    _loudRun = _quietRun = _voicedFrames = _frames = 0;
  }

  /// Feed little-endian 16-bit mono PCM; returns completed utterances (PCM bytes incl. pre-roll).
  List<Uint8List> feed(Uint8List bytes) {
    // Fast path (battery): whole 20 ms frames are read straight from the incoming buffer; only the few samples
    // left over at the end wait in _carry for the next chunk (was: every sample appended to / shifted out of a list)
    final out = <Uint8List>[];
    final n = cfg.frameSamples;
    final bd = ByteData.sublistView(bytes);
    final total = bytes.length ~/ 2;
    var i = 0;
    if (_carry.isNotEmpty) {
      while (_carry.length < n && i < total) {
        _carry.add(bd.getInt16(i * 2, Endian.little));
        i++;
      }
      if (_carry.length < n) return out;
      final u = _frame(Int16List.fromList(_carry));
      _carry.clear();
      if (u != null) out.add(u);
    }
    while (total - i >= n) {
      final f = Int16List(n);
      for (var k = 0; k < n; k++) {
        f[k] = bd.getInt16((i + k) * 2, Endian.little);
      }
      i += n;
      final u = _frame(f);
      if (u != null) out.add(u);
    }
    for (; i < total; i++) {
      _carry.add(bd.getInt16(i * 2, Endian.little));
    }
    return out;
  }

  Uint8List? _frame(Int16List f) {
    final db = levelDb(f);
    _levels.add(db);
    final keep = _framesFor(max(cfg.floorWindowMs, cfg.floorWindowInSpeechMs));
    if (_levels.length > keep) _levels.removeRange(0, _levels.length - keep);
    _seen++;
    final floor = floorDb;
    if (!inSpeech) {
      final onsetFrames = _framesFor(cfg.onsetMs);
      _preRoll.add(f);
      if (_preRoll.length > _framesFor(cfg.preRollMs) + onsetFrames) _preRoll.removeAt(0);
      if (_seen <= _framesFor(cfg.calibrationMs)) return null; // measuring the room first
      // compare with the floor BEFORE this burst began (the newest frames are the burst itself)
      final loud = db > max(_floorBefore(onsetFrames) + cfg.startMarginDb, cfg.minAbsDb);
      _loudRun = loud ? _loudRun + 1 : 0;
      if (_loudRun >= onsetFrames) {
        inSpeech = true;
        _utt
          ..clear()
          ..addAll(_preRoll);
        _preRoll.clear();
        _voicedFrames = _loudRun;
        _frames = _utt.length;
        _quietRun = 0;
      }
      return null;
    }
    _utt.add(f);
    _frames++;
    final voiced = db > max(floor + cfg.endMarginDb, cfg.minAbsDb);
    if (voiced) {
      _voicedFrames++;
      _quietRun = 0;
    } else {
      _quietRun++;
    }
    final tooLong = _frames * cfg.frameMs >= cfg.maxUtteranceMs;
    if (_quietRun < _framesFor(cfg.hangoverMs) && !tooLong) return null;
    inSpeech = false;
    _loudRun = 0;
    final enough = _voicedFrames * cfg.frameMs >= cfg.minSpeechMs;
    final pcm = enough ? _concat(_utt) : null;
    _utt.clear();
    return pcm;
  }

  /// Floor over the window that ends just before the last [recent] frames.
  double _floorBefore(int recent) {
    final end = _levels.length - recent;
    if (end <= 0) return -120;
    final n = min(end, _framesFor(cfg.floorWindowMs));
    var m = _levels[end - n];
    for (var i = end - n; i < end; i++) {
      m = min(m, _levels[i]);
    }
    return m;
  }

  static Uint8List _concat(List<Int16List> frames) {
    final total = frames.fold<int>(0, (a, f) => a + f.length);
    final b = ByteData(total * 2);
    var o = 0;
    for (final f in frames) {
      for (final s in f) {
        b.setInt16(o, s, Endian.little);
        o += 2;
      }
    }
    return b.buffer.asUint8List();
  }
}

/// RIFF/WAVE header for 16-bit mono PCM.
Uint8List wavBytes(Uint8List pcm, {int sampleRate = 16000}) {
  final h = ByteData(44);
  void str(int o, String s) {
    for (var i = 0; i < s.length; i++) {
      h.setUint8(o + i, s.codeUnitAt(i));
    }
  }

  str(0, 'RIFF');
  h.setUint32(4, 36 + pcm.length, Endian.little);
  str(8, 'WAVE');
  str(12, 'fmt ');
  h.setUint32(16, 16, Endian.little);
  h.setUint16(20, 1, Endian.little); // PCM
  h.setUint16(22, 1, Endian.little); // mono
  h.setUint32(24, sampleRate, Endian.little);
  h.setUint32(28, sampleRate * 2, Endian.little);
  h.setUint16(32, 2, Endian.little);
  h.setUint16(34, 16, Endian.little);
  str(36, 'data');
  h.setUint32(40, pcm.length, Endian.little);
  return Uint8List.fromList([...h.buffer.asUint8List(), ...pcm]);
}

// ---------------------------------------------------------------------------------------------- microphone

/// Continuous 16 kHz mono PCM from the microphone (injected so tests run without a phone).
abstract class MicStream {
  Future<bool> hasPermission();
  Future<Stream<Uint8List>> start();
  Future<void> stop();
}

class RecordMicStream implements MicStream {
  AudioRecorder? _rec;

  @override
  Future<bool> hasPermission() => (_rec ??= AudioRecorder()).hasPermission();

  @override
  Future<Stream<Uint8List>> start() async {
    final r = _rec ??= AudioRecorder();
    final stream = await r.startStream(
      const RecordConfig(
        encoder: AudioEncoder.pcm16bits,
        sampleRate: 16000,
        numChannels: 1,
        echoCancel: true, // the app's own voice comes out of the loudspeaker
        noiseSuppress: true,
        autoGain: true,
        // keep listening while the app speaks (we discard those samples ourselves) - the default would pause
        // the recorder for good when text-to-speech takes the audio focus
        audioInterruption: AudioInterruptionMode.none,
        androidConfig: AndroidRecordConfig(
          audioSource: AndroidAudioSource.voiceCommunication, // enables the phone's echo canceller
          manageBluetooth: false,
        ),
      ),
    );
    // this microphone mode switches Android to call mode (earpiece): keep answers on the loudspeaker
    await routeToLoudspeaker();
    return stream;
  }

  @override
  Future<void> stop() async {
    final r = _rec;
    _rec = null;
    if (r == null) return;
    try {
      await r.stop();
    } finally {
      await r.dispose();
    }
  }
}

// ---------------------------------------------------------------------------------------------- commands

enum VoiceCommand {
  repeat,
  pause,
  callHelper,
  endCall,
  acceptCall,
  declineCall,
  help,
  obstacleOn,
  obstacleOff,
  stopTalking,
  guide,
  stopGuide,
  whereAmI,
  facing,
  locationOn,
  locationOff,
  emergency,
  steps,
  resume, // wake phrase: the only thing (with stopAssistance) heard while paused
  stopAssistance,
  speakEnglish,
  speakFrench,
  slower,
  faster,
  erase,
  status,
}

const Map<String, String> _fold = {
  'à': 'a', 'â': 'a', 'ä': 'a', 'á': 'a', 'ã': 'a', //
  'é': 'e', 'è': 'e', 'ê': 'e', 'ë': 'e', //
  'í': 'i', 'ì': 'i', 'î': 'i', 'ï': 'i', //
  'ó': 'o', 'ò': 'o', 'ô': 'o', 'ö': 'o', 'õ': 'o', //
  'ú': 'u', 'ù': 'u', 'û': 'u', 'ü': 'u', //
  'ç': 'c', 'ñ': 'n', 'œ': 'oe', 'æ': 'ae', //
  '’': "'", '‘': "'", 'ʼ': "'", '-': ' ',
};

/// Lower case, accents folded, typographic apostrophes made plain, punctuation removed.
String normalizeSpeech(String s) {
  final b = StringBuffer();
  for (final ch in s.toLowerCase().split('')) {
    b.write(_fold[ch] ?? ch);
  }
  return b.toString().replaceAll(RegExp(r"[^a-z0-9' ]+"), ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
}

const _enWords = {
  'the',
  'is',
  'are',
  'what',
  'whats',
  'where',
  'can',
  'could',
  'i',
  'im',
  'my',
  'this',
  'that',
  'there',
  'here',
  'it',
  'of',
  'to',
  'do',
  'does',
  'did',
  'you',
  'how',
  'which',
  'should',
  'say',
  'says',
  'front',
  'see',
  'am',
  'please',
  'passed',
  'just',
  'any',
  'read',
  'tell',
};
const _frWords = {
  'le',
  'la',
  'les',
  'est',
  'qu',
  'que',
  'quoi',
  'ou',
  'je',
  'j',
  'moi',
  'mon',
  'ma',
  'ce',
  'cette',
  'il',
  'y',
  'devant',
  'panneau',
  'dit',
  'peux',
  'suis',
  'c',
  'quel',
  'quelle',
  'des',
  'du',
  'de',
  'un',
  'une',
  'sur',
  'ici',
  'lis',
  'vois',
  'ecrit',
  'porte',
  'puis',
  'garer',
};

/// The language of a whole sentence from its small function words, when Whisper's own guess is unsure
/// (real phone: "Can I park here?" was answered in French because Whisper's language guess was weak).
/// Returns null for short or mixed input, so single words like "pause" never switch the language.
String? textLanguage(String text) {
  final words = normalizeSpeech(text).replaceAll("'", ' ').split(' ').where((w) => w.isNotEmpty);
  var en = 0, fr = 0;
  for (final w in words) {
    if (_enWords.contains(w)) en++;
    if (_frWords.contains(w)) fr++;
  }
  if (en >= 2 && en >= 2 * fr + 1) return 'en';
  if (fr >= 2 && fr >= 2 * en + 1) return 'fr';
  return null;
}

/// Short spoken commands (EN/FR) handled on the phone; anything else is a question for the AI.
///
/// The WHOLE utterance must be the command (politeness words aside), so a question that merely contains
/// "help" or "repeat" ("can you help me read this sign?") still goes to the AI.
VoiceCommand? parseCommand(String transcript) {
  // Whisper often hears a command twice or as two sentences ("Where am I? Where am I now?"): when EVERY sentence
  // is the same command, it is that command.
  final whole = _parseOne(transcript);
  if (whole != null) return whole;
  final sentences = transcript.split(RegExp(r'[?.!;]+')).map((s) => s.trim()).where((s) => s.isNotEmpty).toList();
  if (sentences.length > 1) {
    final cmds = sentences.map(_parseOne).toSet();
    return cmds.length == 1 ? cmds.first : null;
  }
  return null;
}

VoiceCommand? _parseOne(String transcript) {
  var t = ' ${normalizeSpeech(transcript)} ';
  for (final filler in [
    'please',
    'ok',
    'okay',
    'hey',
    'now',
    'thanks',
    's\'il te plait',
    's\'il vous plait',
    'stp',
    'svp',
    'maintenant',
    'merci',
    'd\'accord',
    'world out loud',
  ]) {
    t = t.replaceAll(' $filler ', ' ');
  }
  t = t.trim().replaceFirst(RegExp(r'^(hey |ok |dis )?(assistant|assistante) '), '');
  if (t.isEmpty) return null;
  bool full(List<String> ps) => ps.any((p) => RegExp('^(?:$p)\$').hasMatch(t));
  const rules = <VoiceCommand, List<String>>{
    VoiceCommand.obstacleOn: [
      '(turn |switch )?(on )?(the )?obstacle (warnings?|alerts?)( on)?',
      '(turn|switch) on (the )?(obstacle )?(warnings?|alerts?)',
      '(turn|switch) (the )?(obstacle )?(warnings?|alerts?) on',
      '(active|activer|allume|allumer) les alertes( d\'obstacles?| obstacles?)?',
      'alertes? (d\')?obstacles? (activees?|on)',
    ],
    // Whisper often hears "off" as "of" (live test 2026-11-10: "obstacle warning of", "turn of the warnings")
    VoiceCommand.obstacleOff: [
      '(the )?obstacle (warnings?|alerts?) (off|of)',
      '(turn|switch|stop) (off|of) (the )?(obstacle )?(warnings?|alerts?)',
      '(turn|switch) (the )?(obstacle )?(warnings?|alerts?) (off|of)',
      '(i said )?(turn|switch) (off|of) (the )?(obstacle )?(warnings?|alerts?).*',
      'no (more )?(obstacle )?(warnings?|alerts?)',
      '(desactive|desactiver|coupe|couper|eteins|eteindre) les alertes( d\'obstacles?| obstacles?)?',
      'alertes? (d\')?obstacles? (desactivees?|off)',
    ],
    VoiceCommand.endCall: ['end (the )?call', 'hang up', 'raccroche(r)?', 'termine(r)? l\'appel'],
    VoiceCommand.acceptCall: [
      'accept( the call)?',
      'answer( the call)?',
      'yes accept',
      'accepte(r)?( l\'appel)?',
      'reponds',
      'repondre',
    ],
    VoiceCommand.declineCall: ['decline( the call)?', 'reject( the call)?', 'refuse(r)?( l\'appel)?'],
    VoiceCommand.callHelper: [
      // any "call / get / contact" + who helps: "call the assistant", "can you call my helper for me"
      '(can you |could you |would you |will you |i want to |i would like to |i d like to |i need to |let me |go )?'
          '(call|ring|phone|contact|get|reach|connect me (to|with)|put me through to) '
          '(my |the |a |an |our |me |me a |me an |me my |me the )?'
          '(assistant|assistance|helper|help|human helper|support|operator|guide|caregiver|carer|volunteer|agent|'
          'person|real person|human|someone|somebody|family|friend)'
          '( for me| now| right now| please)?',
      'call for (help|assistance)',
      'i need (a |my |the |an )?(helper|assistant|assistance|human|real person|person)',
      'i need to (talk|speak) to (someone|somebody|a person|a human|my helper|my assistant|the assistant)',
      '(tu peux |peux tu |pouvez vous |je veux |je voudrais )?'
          '(appelle(r)?|appeler|contacte(r)?|joins|joindre) '
          '(mon |ma |le |la |l\'|un |une )?'
          '(assistant|assistante|aide|aidant|aidante|accompagnateur|accompagnatrice|operateur|operatrice|'
          'personne|quelqu\'un|humain|famille|ami|amie)'
          '( pour moi| maintenant)?',
      'j\'ai besoin (d\'aide|d\'assistance|d\'une personne|de quelqu\'un|de mon aide|de mon assistant|d\'un humain)',
      'appelle(r)? (mon aide|une personne|quelqu\'un|de l\'aide|la personne qui m\'aide)',
      'appelle(r)?',
      'je veux parler a (une personne|quelqu\'un)',
      'i want to (talk|speak) to (a person|someone|my helper)',
    ],
    VoiceCommand.repeat: [
      'repeat( that| it| the answer)?',
      'say (that|it) again',
      'again',
      'what did you say',
      'repete(r)?( la reponse)?',
      'redis( le)?',
      'tu peux repeter',
      'pardon',
    ],
    VoiceCommand.pause: [
      '(stop|pause) listening',
      'pause',
      'arrete(r)? d\'ecouter',
      'arrete(r)? l\'ecoute',
      'mets en pause',
      'pause (l\'ecoute|toi)',
    ],
    VoiceCommand.resume: _wakePatterns,
    VoiceCommand.stopAssistance: [
      '(stop|end|turn off|close) (the )?assistance',
      'goodbye',
      'good bye',
      'bye bye',
      'close the app(lication)?',
      'au revoir',
      'arrete(r)? l\'assistance',
      'arrete(r)? (l\' ?)?assistance',
      'ferme(r)? l\'app(lication|li)?',
    ],
    VoiceCommand.speakEnglish: [
      '(speak|talk|answer|switch to|change to)( in)? english',
      '(in )?english please',
      'in english',
      'english',
      'anglais',
      'parle(r|z)? (en )?anglais',
      'en anglais',
      'passe(r)? en anglais',
      'reponds en anglais',
    ],
    VoiceCommand.speakFrench: [
      '(speak|talk|answer|switch to|change to)( in)? french',
      '(in )?french please',
      'in french',
      'french',
      'francais',
      'parle(r|z)? (en )?francais',
      'en francais',
      'passe(r)? en francais',
      'reponds en francais',
    ],
    VoiceCommand.slower: [
      '(speak|talk|go|read) (a bit |a little )?(more )?(slower|slowly|more slowly)',
      'slower',
      'slow down',
      'too fast',
      'parle(z)? (un peu )?plus (lentement|doucement)',
      'plus lentement',
      'moins vite',
      'trop vite',
    ],
    VoiceCommand.faster: [
      '(speak|talk|go|read) (a bit |a little )?faster',
      'faster',
      'speed up',
      'too slow',
      'parle(z)? (un peu )?plus vite',
      'plus vite',
      'trop lent',
    ],
    VoiceCommand.erase: [
      '(erase|delete|clear|wipe) (my |the |this )?(session|data)',
      '(erase|delete|clear|wipe) everything',
      'efface(r)? (ma |la |cette )?session',
      'efface(r)? (mes )?donnees',
      'supprime(r)? (ma session|mes donnees)',
      'efface(r)? tout',
    ],
    VoiceCommand.status: [
      'status',
      'what\'?s happening',
      'what is happening',
      'what\'?s going on',
      'are you (listening|there|on)',
      'etat',
      'statut',
      'qu\'est ce qui se passe',
      'que se passe t il',
      'tu m\'ecoutes',
    ],
    VoiceCommand.emergency: [
      'emergency',
      'this is an emergency',
      'help me (it s an )?emergency',
      'sos',
      'urgence',
      'c est une urgence',
      'au secours',
    ],
    // real transcripts (2026-11-29): "Where I am", "Where is my location?", "Where am I? Where am I now?"
    VoiceCommand.whereAmI: [
      '(tell me )?where (am i|i am|are we|we are)( right)?( at)?( exactly)?',
      '(where|what)(\'s| s| is) my (current )?(location|position)',
      '(my|current) (location|position)',
      'what(\'s| s| is) this place',
      'what place is this',
      '(what|which) street( is this| am i on| is it)?',
      'ou (suis je|je suis|sommes nous|on est)( maintenant| exactement)?',
      'ou est ce que (je suis|on est)',
      '(je suis|on est) ou( la)?',
      'c\'?est ou ici',
      'c est ou ici',
      '(quelle est )?ma (position|localisation)',
      'quelle (est cette )?rue',
      'dans quelle rue (suis je|je suis)',
    ],
    VoiceCommand.facing: [
      'which (way|direction) am i facing',
      'what direction am i facing',
      'which way is north',
      'quelle direction',
      'dans quelle direction (je suis|suis je)',
      'je regarde (vers )?ou',
    ],
    VoiceCommand.locationOn: [
      '(turn on|switch on|enable|share) (my )?(location|gps|position)( sharing)?',
      'location( sharing)? on',
      '(active|activer|partage|partager) (la |ma )?(localisation|position)',
    ],
    VoiceCommand.locationOff: [
      '(turn off|switch off|disable|stop sharing) (my )?(location|gps|position)( sharing)?',
      'location( sharing)? off',
      '(desactive|desactiver|arrete de partager) (la |ma )?(localisation|position)',
    ],
    VoiceCommand.steps: ['how many steps( did i (walk|take))?', 'combien de pas'],
    VoiceCommand.stopGuide: [
      '(stop|stop the) (checking|guiding|guidance)',
      'stop guiding me',
      'arrete(r)? de (verifier|guider|me guider)',
    ],
    VoiceCommand.guide: [
      '(keep|continue|start) (checking|guiding( me)?|watching)( the way)?',
      'guide me',
      'check (the way|again)',
      'guide moi',
      'continue(r)? (de|a) (verifier|guider|me guider)',
      'verifie(r)? (le chemin|encore)',
    ],
    VoiceCommand.stopTalking: ['stop talking', 'be quiet', 'silence', 'tais toi', 'chut', 'stop', 'arrete'],
    VoiceCommand.help: ['help', 'what can i say', 'aide', 'que puis je dire', 'qu\'est ce que je peux dire'],
  };
  for (final e in rules.entries) {
    if (full(e.value)) return e.key;
  }
  return null;
}

/// Wake phrases: while paused, the app reacts ONLY to these (and to "stop assistance").
const _wakePatterns = [
  'resume( listening)?',
  'continue( listening)?',
  'i\'?m back',
  'i am back',
  'wake up',
  'start listening( again)?',
  'listen( again)?',
  'reprends?( l\'ecoute)?',
  'reprendre( l\'ecoute)?',
  'continue(r)?',
  'je suis (la|revenue?|de retour)',
  'reveille toi',
  'ecoute( moi)?',
];

/// While paused: only a wake phrase or "stop assistance" counts; everything else is ignored.
VoiceCommand? parsePausedCommand(String transcript) {
  final c = parseCommand(transcript);
  return c == VoiceCommand.resume || c == VoiceCommand.stopAssistance ? c : null;
}

/// Onboarding answer to "Say English, or dites Français". The words win; otherwise the language Whisper heard
/// (when it was sure) decides, so "bonjour" or "oui" chooses French. Naming both is not an answer.
Lang? parseLanguageChoice(String transcript, {String? detected, double? probability}) {
  final w = normalizeSpeech(transcript).replaceAll("'", ' ').split(' ').toSet();
  final en = w.intersection({'english', 'anglais', 'inglese', 'ingles'}).isNotEmpty;
  final fr = w.intersection({'french', 'francais', 'france', 'franca', 'fransais'}).isNotEmpty;
  if (en != fr) return en ? Lang.en : Lang.fr;
  if (en && fr) return null;
  if ((probability ?? 0) >= 0.7 && w.where((x) => x.isNotEmpty).isNotEmpty) {
    if (detected == 'fr') return Lang.fr;
    if (detected == 'en') return Lang.en;
  }
  return null;
}

/// A spoken yes / no (EN + FR), e.g. for consent ("I agree"), obstacle warnings or "erase my session?".
/// Negations win ("I don't agree", "pas d'accord"); an unclear reply is null.
bool? parseYesNo(String transcript) {
  final t = normalizeSpeech(transcript).replaceAll("'", ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
  if (t.isEmpty) return null;
  final w = t.split(' ').toSet();
  bool phrase(List<String> ps) => ps.any((p) => RegExp('(^| )(?:$p)( |\$)').hasMatch(t));
  final no =
      w.intersection({'no', 'nope', 'nah', 'non', 'never', 'jamais', 'refuse', 'disagree', 'decline'}).isNotEmpty ||
      phrase([
        'don t',
        'do not',
        'not now',
        'no thanks',
        'pas d accord',
        'je refuse',
        'ne suis pas',
        'non merci',
        'pas maintenant',
        'i don t agree',
        'cancel',
        'annule(r)?',
      ]);
  final yes =
      w.intersection({
        'yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'agree', 'agreed', 'oui', 'ouais', 'accept', //
        'accepte', 'correct', 'absolutely', 'certainly', 'affirmative',
      }).isNotEmpty ||
      phrase(['i agree', 'd accord', 'of course', 'bien sur', 'go ahead', 'all right', 'alright', 'vas y', 'allez y']);
  if (no) return false; // "no, I don't agree", "pas d'accord", "yes... no, cancel" -> no
  return yes ? true : null;
}

/// The answer to an incoming call, said naturally ("yes", "OK accept", "not now", "oui", "non merci").
///
/// Only used while the phone rings, so it can be far more forgiving than [parseCommand]: Whisper often hears a
/// lone "accept" as "except" or "accepted". An utterance naming both choices ("accept or decline", e.g. the
/// app's own prompt) is not an answer.
VoiceCommand? parseCallReply(String transcript) {
  final t = normalizeSpeech(transcript).replaceAll("'", ' ');
  if (t.isEmpty) return null;
  final w = t.split(' ').toSet();
  bool word(Set<String> s) => w.any(s.contains);
  bool phrase(List<String> ps) => ps.any((p) => RegExp('(^| )(?:$p)( |\$)').hasMatch(t));
  final accept =
      word({
        'accept', 'accepted', 'accepting', 'except', 'answer', 'answered', //
        'accepte', 'accepter', 'acceptez', 'reponds', 'repondre', 'decroche', 'decrocher',
      }) ||
      phrase(['pick (it )?up', 'take (it|the call)', 'go ahead', 'put (him|her|them) through', 'vas y', 'allez y']);
  final decline =
      word({
        'decline',
        'declined',
        'reject',
        'rejected',
        'refuse',
        'refused',
        'refuser',
        'refusez',
        'ignore',
        'later',
      }) ||
      phrase(['not now', 'plus tard', 'pas maintenant', 'hang up', 'raccroche(r)?', 'no thanks', 'non merci']);
  if (accept != decline) return accept ? VoiceCommand.acceptCall : VoiceCommand.declineCall;
  if (accept && decline) return null;
  final yes =
      word({'yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'oui', 'ouais'}) ||
      phrase(['d accord', 'of course', 'bien sur', 'all right', 'alright']);
  final no = word({'no', 'nope', 'nah', 'non'});
  if (yes != no) return yes ? VoiceCommand.acceptCall : VoiceCommand.declineCall;
  return null;
}

final _wakeWord = RegExp(r'^(hey |ok |okay |dis |he )?(assistant|assistante|world out loud)\b');
final _requestStart = RegExp(
  r'^(what|whats|what s|where|wheres|where s|who|whos|which|how|why|when|is|are|am|was|were|can|could|do|does|did|'
  r'will|would|should|any|tell|read|describe|look|find|check|show|count|guide|help|say|give me the|'
  r'quoi|que|qu|quel|quelle|quels|quelles|ou|comment|combien|pourquoi|quand|est ce|y a t il|peux|pouvez|puis|'
  r'dis moi|dites moi|lis|lisez|decris|decrivez|regarde|regardez|cherche|trouve|verifie|aide|montre|compte|'
  r'qui)\b',
);
final _requestInside = RegExp(
  r"\b(in front of me|around me|ahead of me|near me|on my (left|right)|(i want|i need|i d like) to (know|read|"
  r"find|see|go|pass)|devant moi|autour de moi|a ma (gauche|droite)|je (veux|voudrais) (savoir|lire|trouver|"
  r"passer|aller))\b",
);

/// Is this sentence meant for the assistant? It answers questions and requests ("what's ahead", "read this",
/// "can I pass", anything starting with "assistant"), not a conversation nearby or the user talking to someone
/// else ("I'm a DJ", "give me your hand"). Commands are handled before this check, so they always work.
bool isForAssistant(String transcript) {
  final raw = transcript.trim();
  if (raw.endsWith('?')) return true; // Whisper punctuates questions
  final t = normalizeSpeech(raw).replaceAll("'", ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
  if (t.isEmpty) return false;
  return _wakeWord.hasMatch(t) || _requestStart.hasMatch(t) || _requestInside.hasMatch(t);
}

/// Words a screen reader adds when it reads a control ("Pause listening, button, double tap to activate").
const _screenReaderWords = {
  'button', 'double', 'tap', 'activate', 'heading', 'selected', 'switch', 'checked', 'unchecked', //
  'bouton', 'appuyez', 'deux', 'fois', 'activer', 'titre', 'selectionne', 'interrupteur', 'coche',
  'to', 'pour', 'on', 'off', 'active', 'desactive', //
};

Set<String> _words(String s) => normalizeSpeech(s).split(' ').where((w) => w.length > 1).toSet();

/// True when [heard] is most likely the app itself (its loudspeaker) or the screen reader, picked up by the
/// microphone - not the user. Three rules, so that SHORT spoken commands ("help", "accept", "repeat") still
/// work even though the app says those words too:
/// * the transcript repeats something said recently, exactly;
/// * it has 3+ words and at least 70 % of them come from one recently spoken text (a fragment of an answer);
/// * it contains screen-reader words ("button", "double tap") and the rest comes from an on-screen label.
bool isSelfEcho(String heard, Iterable<String> recentlySaid, {Iterable<String> uiLabels = const []}) {
  final hn = normalizeSpeech(heard);
  final h = _words(heard);
  if (h.isEmpty) return false;
  for (final s in recentlySaid) {
    if (normalizeSpeech(s) == hn && h.length >= 2) return true;
    if (h.length < 3) continue;
    final w = _words(s);
    if (w.isNotEmpty && h.intersection(w).length / h.length >= 0.7) return true;
  }
  final reader = h.intersection(_screenReaderWords);
  if (reader.isNotEmpty) {
    final rest = h.difference(_screenReaderWords);
    if (rest.isEmpty) return true;
    for (final l in [...uiLabels, ...recentlySaid]) {
      final w = _words(l);
      if (w.isNotEmpty && rest.difference(w).isEmpty) return true;
    }
  }
  return false;
}

/// Spoken hint text listing the commands, per language.
String commandsHelp(Lang lang) => tr(lang, 'voice.help');
