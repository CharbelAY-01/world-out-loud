import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:world_out_loud/src/l10n.dart';
import 'package:world_out_loud/src/speech.dart';
import 'package:world_out_loud/src/voice.dart';

import 'fakes.dart';

List<Uint8List> run(Vad v, List<Uint8List> chunks) => [for (final c in chunks) ...v.feed(c)];

double secondsOf(Uint8List pcm) => pcm.length / 2 / 16000;

/// Speech-like energy: 200 ms "syllables" with short quieter gaps (real speech is never a constant level).
Uint8List syllables(double seconds) {
  final out = <int>[];
  var t = 0.0;
  while (t < seconds) {
    out
      ..addAll(tonePcm(0.2))
      ..addAll(tonePcm(0.06, amplitude: 300));
    t += 0.26;
  }
  return Uint8List.fromList(out);
}

void main() {
  group('language of a sentence from its words (real phone: English question answered in French)', () {
    test('whole sentences are recognised', () {
      expect(textLanguage('Can I park here?'), 'en');
      expect(textLanguage('What does the sign say?'), 'en');
      expect(textLanguage('What did the sign I just passed say?'), 'en');
      expect(textLanguage("Qu'est-ce qu'il y a devant moi ?"), 'fr');
      expect(textLanguage("C'est quoi ce panneau ?"), 'fr');
      expect(textLanguage('Est-ce que je peux me garer ici ?'), 'fr');
    });
    test('single words and mixed or unknown input never decide', () {
      expect(textLanguage('Pause'), isNull);
      expect(textLanguage('Status'), isNull);
      expect(textLanguage('OK'), isNull);
      expect(textLanguage(''), isNull);
    });
  });

  group('voice-activity detector', () {
    test('silence never produces an utterance', () {
      expect(run(Vad(), [silencePcm(5)]), isEmpty);
    });

    test('one spoken stretch -> one utterance, with ~300 ms of audio before the onset kept', () {
      final out = run(Vad(), [silencePcm(1), tonePcm(0.8), silencePcm(1.2)]);
      expect(out, hasLength(1));
      // 0.8 s voiced + pre-roll (<= 0.42 s) + hang-over (0.75 s)
      expect(secondsOf(out.single), inInclusiveRange(1.5, 2.1));
    });

    test('arrives in small chunks exactly like one big buffer', () {
      final all = Uint8List.fromList([...silencePcm(0.5), ...tonePcm(0.6), ...silencePcm(1)]);
      final chunks = [
        for (var i = 0; i < all.length; i += 640) all.sublist(i, i + 640 > all.length ? all.length : i + 640),
      ];
      final a = run(Vad(), [all]);
      final b = run(Vad(), chunks);
      expect(b, hasLength(1));
      expect(b.single.length, a.single.length);
    });

    test('a short click or cough (< 350 ms of sound) is dropped', () {
      expect(run(Vad(), [silencePcm(1), tonePcm(0.2), silencePcm(1.2)]), isEmpty);
    });

    test('two questions separated by a pause -> two utterances', () {
      final out = run(Vad(), [silencePcm(0.5), tonePcm(0.7), silencePcm(1.2), tonePcm(0.7), silencePcm(1.2)]);
      expect(out, hasLength(2));
    });

    test('a short breath inside a sentence does not split it', () {
      final out = run(Vad(), [silencePcm(0.5), tonePcm(0.6), silencePcm(0.3), tonePcm(0.6), silencePcm(1.2)]);
      expect(out, hasLength(1));
    });

    test('very long speech is cut at 12 s so a question is never unbounded', () {
      final out = run(Vad(), [silencePcm(0.5), syllables(20), silencePcm(1)]);
      expect(secondsOf(out.first), inInclusiveRange(11.5, 12.5));
    });

    test('a constant sound that starts mid-way (a passing bus) ends within ~5 s instead of 12 s', () {
      final out = run(Vad(), [silencePcm(1), tonePcm(8, amplitude: 4000, hz: 90), silencePcm(1)]);
      expect(out, isNotEmpty);
      expect(secondsOf(out.first), lessThan(6), reason: 'the floor catches up with a steady sound');
    });

    test('steady background hum adapts the noise floor and does not trigger; louder speech over it does', () {
      final v = Vad();
      expect(run(v, [tonePcm(4, amplitude: 600, hz: 50)]), isEmpty, reason: 'constant hum ~-35 dBFS');
      final hum = tonePcm(1.5, amplitude: 600, hz: 50);
      final voice = tonePcm(0.8, amplitude: 9000);
      final mixed = Uint8List.fromList(voice);
      final bh = ByteData.sublistView(hum), bm = ByteData.sublistView(mixed);
      for (var i = 0; i < mixed.length; i += 2) {
        bm.setInt16(
          i,
          (bm.getInt16(i, Endian.little) + bh.getInt16(i, Endian.little)).clamp(-32768, 32767),
          Endian.little,
        );
      }
      expect(run(v, [mixed, tonePcm(1.5, amplitude: 600, hz: 50)]), hasLength(1));
    });

    test('reset() drops a half-heard utterance (used while the app itself is talking)', () {
      final v = Vad();
      run(v, [silencePcm(0.5), tonePcm(0.5)]);
      expect(v.inSpeech, isTrue);
      v.reset();
      expect(run(v, [silencePcm(1.5)]), isEmpty);
    });
  });

  test('WAV header: 16 kHz mono 16-bit PCM, sizes correct', () {
    final pcm = tonePcm(0.1);
    final w = wavBytes(pcm);
    final b = ByteData.sublistView(w);
    expect(String.fromCharCodes(w.sublist(0, 4)), 'RIFF');
    expect(String.fromCharCodes(w.sublist(8, 12)), 'WAVE');
    expect(b.getUint16(22, Endian.little), 1);
    expect(b.getUint32(24, Endian.little), 16000);
    expect(b.getUint16(34, Endian.little), 16);
    expect(b.getUint32(40, Endian.little), pcm.length);
    expect(w.length, 44 + pcm.length);
  });

  group('spoken commands (EN / FR)', () {
    const cases = {
      'Repeat': VoiceCommand.repeat,
      'repeat please': VoiceCommand.repeat,
      'Say that again.': VoiceCommand.repeat,
      'Répète, s’il te plaît.': VoiceCommand.repeat,
      'Pause listening': VoiceCommand.pause,
      'Pause.': VoiceCommand.pause,
      'Arrête d’écouter': VoiceCommand.pause,
      'Call my helper': VoiceCommand.callHelper,
      'Appelle mon aide': VoiceCommand.callHelper,
      'I want to talk to a person': VoiceCommand.callHelper,
      'End call': VoiceCommand.endCall,
      'Raccroche': VoiceCommand.endCall,
      'Accept': VoiceCommand.acceptCall,
      'Accepte l’appel': VoiceCommand.acceptCall,
      'Decline': VoiceCommand.declineCall,
      'Refuse': VoiceCommand.declineCall,
      'Help': VoiceCommand.help,
      'Keep checking': VoiceCommand.guide,
      'Guide me': VoiceCommand.guide,
      'Continue de vérifier': VoiceCommand.guide,
      'Stop checking': VoiceCommand.stopGuide,
      'Arrête de vérifier': VoiceCommand.stopGuide,
      'Stop': VoiceCommand.stopTalking,
      'Arrête': VoiceCommand.stopTalking,
      'What can I say?': VoiceCommand.help,
      'Aide': VoiceCommand.help,
      'Obstacle warnings on': VoiceCommand.obstacleOn,
      'Turn off obstacle warnings': VoiceCommand.obstacleOff,
      'Active les alertes d’obstacles': VoiceCommand.obstacleOn,
      'Désactive les alertes d’obstacles': VoiceCommand.obstacleOff,
      // real transcripts from the 2026-11-10 phone test ("off" heard as "of")
      'obstacle warning of': VoiceCommand.obstacleOff,
      'I said turn of the warnings of the call warnings of': VoiceCommand.obstacleOff,
      'Turn off the warnings': VoiceCommand.obstacleOff,
      'Turn on the warnings': VoiceCommand.obstacleOn,
    };
    for (final e in cases.entries) {
      test('"${e.key}" -> ${e.value.name}', () => expect(parseCommand(e.key), e.value));
    }

    // the spoken help names every main command, in words the parser really accepts (EN and FR)
    const helpCommands = {
      Lang.en: {
        'where am I': VoiceCommand.whereAmI,
        'which way am I facing': VoiceCommand.facing,
        'how many steps': VoiceCommand.steps,
        'keep checking': VoiceCommand.guide,
        'or stop': null, // "stop" (stopTalking) also ends checking
        'emergency': VoiceCommand.emergency,
        'share my location': VoiceCommand.locationOn,
        'stop sharing my location': VoiceCommand.locationOff,
        'call the assistant': VoiceCommand.callHelper,
        'repeat': VoiceCommand.repeat,
        'pause': VoiceCommand.pause,
        'resume': VoiceCommand.resume,
        'speak French': VoiceCommand.speakFrench,
        'slower': VoiceCommand.slower,
        'faster': VoiceCommand.faster,
        'status': VoiceCommand.status,
        'erase my session': VoiceCommand.erase,
        'stop assistance': VoiceCommand.stopAssistance,
      },
      Lang.fr: {
        'où suis-je': VoiceCommand.whereAmI,
        'dans quelle direction suis-je': VoiceCommand.facing,
        'combien de pas': VoiceCommand.steps,
        'continue de vérifier': VoiceCommand.guide,
        'ou arrête': null,
        'urgence': VoiceCommand.emergency,
        'partage ma position': VoiceCommand.locationOn,
        'arrête de partager ma position': VoiceCommand.locationOff,
        'appelle l’assistant': VoiceCommand.callHelper,
        'répète': VoiceCommand.repeat,
        'pause': VoiceCommand.pause,
        'reprends': VoiceCommand.resume,
        'parle anglais': VoiceCommand.speakEnglish,
        'plus lentement': VoiceCommand.slower,
        'plus vite': VoiceCommand.faster,
        'état': VoiceCommand.status,
        'efface ma session': VoiceCommand.erase,
        'arrête l’assistance': VoiceCommand.stopAssistance,
      },
    };
    for (final lang in helpCommands.keys) {
      test('spoken help (${lang.code}) lists the main commands, each one understood', () {
        final help = tr(lang, 'voice.help');
        expect(help.split(RegExp(r'[.!?]\s')).length, lessThanOrEqualTo(4), reason: 'listenable: few sentences');
        for (final e in helpCommands[lang]!.entries) {
          expect(help, contains(e.key), reason: 'help mentions "${e.key}"');
          if (e.value != null) {
            final c = e.value == VoiceCommand.resume ? parsePausedCommand(e.key) : parseCommand(e.key);
            expect(c, e.value, reason: '"${e.key}" is understood');
          }
        }
        expect(parseCommand(lang == Lang.en ? 'stop' : 'arrête'), VoiceCommand.stopTalking);
      });
    }
    for (final q in [
      'What does the sign say?',
      'Can you help me read this sign?',
      'Could you repeat what the sign said a minute ago?',
      'Comment s’appelle ce magasin ?',
      'Is there a door in front of me?',
      'Que dit le panneau ?',
      '',
    ]) {
      test('question, not a command: "$q"', () => expect(parseCommand(q), isNull));
    }
  });

  group('self-echo filter', () {
    test('what the app just said, heard back through the microphone, is recognised', () {
      expect(isSelfEcho('the sign says exit', ['The sign says: EXIT.']), isTrue);
      expect(
        isSelfEcho('Listening paused, tap the big button', ['Listening paused. Tap the big button to listen again.']),
        isTrue,
      );
    });
    test('the screen reader reading a button aloud is recognised, a short command is not', () {
      expect(isSelfEcho('Pause listening, button.', [], uiLabels: ['Pause listening']), isTrue);
      expect(isSelfEcho('Repeat. Double tap to activate.', [], uiLabels: ['Repeat']), isTrue);
      expect(isSelfEcho('Repeat', [], uiLabels: ['Repeat']), isFalse, reason: 'the user saying the command');
      expect(isSelfEcho('Aide', ['Dites aide pour savoir ce que vous pouvez dire.']), isFalse);
      expect(isSelfEcho('Accept', ['Your helper wants to talk. Accept or decline.']), isFalse);
    });
    test('a real question is not mistaken for an echo', () {
      expect(isSelfEcho('What does the sign say?', ['The sign says: EXIT.']), isFalse);
      expect(isSelfEcho('Is the door open?', ['Pause listening', 'Repeat', 'Stop assistance']), isFalse);
    });
  });

  group('answering an incoming call', () {
    const accept = VoiceCommand.acceptCall, decline = VoiceCommand.declineCall;
    final cases = <String, VoiceCommand?>{
      'Accept.': accept,
      'Except.': accept, // Whisper's usual mishearing of a lone "accept"
      'Accepted.': accept,
      'Yes.': accept,
      'Yeah, sure.': accept,
      'OK, answer it.': accept,
      'Pick it up.': accept,
      'Oui.': accept,
      "D'accord.": accept,
      'Accepte.': accept,
      'Decline.': decline,
      'Reject.': decline,
      'No.': decline,
      'Not now.': decline,
      'Later.': decline,
      'Non merci.': decline,
      'Refuse.': decline,
      'Plus tard.': decline,
      'Accept or decline.': null, // the app's own prompt, or undecided
      'Yes, no.': null,
      'Spider-Man, hey Spider-Man.': null,
      "I don't know.": null,
      '': null,
    };
    for (final e in cases.entries) {
      test('"${e.key}" -> ${e.value?.name}', () => expect(parseCallReply(e.key), e.value));
    }
  });

  group('is it meant for the assistant?', () {
    // heard during the live test of 2026-11-16 and answered, although nobody was asking the assistant
    const notForMe = [
      "Let's see if we can do that.",
      "I'm going to send out this phone to the public.",
      "I don't even know.",
      "You want to take a lot of time? I'll see you later.",
      'Okay, be-o-be-o-be-o.',
      'Wow, wow, wow. Spider-Man, hey, Spider-Man.',
      "I don't know what to say.",
      'That is the home of the party.',
      'Talk to you soon.',
      "I'm going to be back in a minute.",
      "We'll see you in the photo.",
      "I'm a DJ.",
      "On the screen, it's all on the screen.",
      'Give me your hand.',
      'This is the WSL.',
      'Mm-hmm.',
      "So I'm going to click on this.",
      'If you need help with the card, tell me.',
      'This is a service for a normal person.',
      'Thank you, thank you.',
      "C'est la maison de la fête.",
    ];
    const forMe = [
      "What's in front of me",
      'Can I pass?',
      'Read the sign',
      'Describe the room',
      'Is the door open',
      'How many chairs are there',
      'Assistant, what is that',
      'I want to know what is ahead',
      'Tell me what you see',
      "Qu'est-ce qu'il y a devant moi",
      'Est-ce que la porte est ouverte',
      'Où est la porte',
      'Lis le panneau',
      'Je veux savoir ce qui est à ma gauche',
      'Il y a quoi devant moi ?',
    ];
    for (final s in notForMe) {
      test('ignored: "$s"', () => expect(isForAssistant(s), isFalse));
    }
    for (final s in forMe) {
      test('answered: "$s"', () => expect(isForAssistant(s), isTrue));
    }
  });

  test('the app never waits forever for its own voice: a time limit per sentence', () {
    expect(TtsSpeaker.maxSpeakingTime('', 0.5), const Duration(seconds: 3));
    final long = TtsSpeaker.maxSpeakingTime('x' * 100, 0.5);
    expect(long, const Duration(milliseconds: 12000), reason: '3 s + 90 ms per character at the normal rate');
    expect(TtsSpeaker.maxSpeakingTime('x' * 100, 1.0) < long, isTrue, reason: 'faster speech, shorter limit');
    expect(TtsSpeaker.maxSpeakingTime('x' * 5000, 0.5), const Duration(seconds: 45));
  });

  test('calling the helper: any natural way of asking, in English and French', () {
    for (final t in [
      'Call the assistant.',
      'Call my assistant',
      'Can you call my helper for me?',
      'Assistant, call my helper.',
      'Please call someone.',
      'Get me a person.',
      'Contact my helper now.',
      'Connect me to my helper.',
      'I need assistance.',
      'I need a human.',
      'I need to talk to someone.',
      'Call my family.',
      'Appelle mon assistant.',
      'Tu peux appeler mon aidant ?',
      "Contacte quelqu'un.",
      "J'ai besoin d'aide.",
      "J'ai besoin de quelqu'un.",
    ]) {
      expect(parseCommand(t), VoiceCommand.callHelper, reason: t);
    }
    // questions for the AI are not calls
    for (final t in ['What is in front of me?', 'Read the sign.', 'Is the assistant working?', 'Help.']) {
      expect(parseCommand(t), isNot(VoiceCommand.callHelper), reason: t);
    }
  });

  group('new voice commands (EN / FR)', () {
    const cases = {
      // stop assistance
      'Stop assistance': VoiceCommand.stopAssistance,
      'Goodbye.': VoiceCommand.stopAssistance,
      'Close the app': VoiceCommand.stopAssistance,
      'Au revoir.': VoiceCommand.stopAssistance,
      'Arrête l’assistance.': VoiceCommand.stopAssistance,
      // wake phrases
      'Resume': VoiceCommand.resume,
      'Continue.': VoiceCommand.resume,
      "I'm back": VoiceCommand.resume,
      'Wake up': VoiceCommand.resume,
      'Reprends.': VoiceCommand.resume,
      'Je suis là.': VoiceCommand.resume,
      // language
      'Speak French': VoiceCommand.speakFrench,
      'In French please': VoiceCommand.speakFrench,
      'Parle français': VoiceCommand.speakFrench,
      'In English please.': VoiceCommand.speakEnglish,
      'Parle anglais': VoiceCommand.speakEnglish,
      'Speak English': VoiceCommand.speakEnglish,
      // speech rate
      'Speak slower': VoiceCommand.slower,
      'Slow down please': VoiceCommand.slower,
      'Parle plus lentement': VoiceCommand.slower,
      'Speak faster': VoiceCommand.faster,
      'Parle plus vite': VoiceCommand.faster,
      // erase
      'Erase my session': VoiceCommand.erase,
      'Delete my data.': VoiceCommand.erase,
      'Efface ma session': VoiceCommand.erase,
      'Efface mes données': VoiceCommand.erase,
      // status
      'Status': VoiceCommand.status,
      "What's happening?": VoiceCommand.status,
      'What is happening': VoiceCommand.status,
      'Qu’est-ce qui se passe ?': VoiceCommand.status,
      'État': VoiceCommand.status,
      // where am I: real transcripts heard on the phone, and variants
      'Where I am': VoiceCommand.whereAmI,
      'Where am I? Where am I?': VoiceCommand.whereAmI,
      'Where is my location?': VoiceCommand.whereAmI,
      'Where is my location? Where am I now?': VoiceCommand.whereAmI,
      'Where am I right now?': VoiceCommand.whereAmI,
      "What's my location?": VoiceCommand.whereAmI,
      'My position please': VoiceCommand.whereAmI,
      'What is this place?': VoiceCommand.whereAmI,
      'Which street is this?': VoiceCommand.whereAmI,
      'Où suis-je ?': VoiceCommand.whereAmI,
      'Où est-ce que je suis ?': VoiceCommand.whereAmI,
      "C'est où ici ?": VoiceCommand.whereAmI,
      'Ma position': VoiceCommand.whereAmI,
      'OK. Accept.': VoiceCommand.acceptCall,
    };
    for (final e in cases.entries) {
      test('"${e.key}" -> ${e.value.name}', () => expect(parseCommand(e.key), e.value));
    }

    // questions for the AI must stay questions (no over-matching)
    for (final q in [
      "What's in front of me?",
      'Read the sign',
      'What is happening in front of me?',
      'Where is the door?',
      'Where did I see the exit?',
      'Where is my phone?',
      'Where are my keys?',
      'Is there a slower lane?',
      'Can I continue straight ahead?',
      'What does the status board say?',
      'Is the exit in English or French?',
      'Lis le panneau',
      'Où est la porte ?',
      'Stop. What is that?',
      'Where am I? What is in front of me?',
    ]) {
      test('"$q" goes to the AI', () => expect(parseCommand(q), isNull));
    }

    test('while paused only "resume" and "stop assistance" count', () {
      expect(parsePausedCommand('Resume'), VoiceCommand.resume);
      expect(parsePausedCommand('Stop assistance'), VoiceCommand.stopAssistance);
      expect(parsePausedCommand('Repeat'), isNull);
      expect(parsePausedCommand('Where am I?'), isNull);
      expect(parsePausedCommand('What does the sign say?'), isNull);
    });
  });

  group('spoken setup answers', () {
    test('language by name (EN/FR words)', () {
      expect(parseLanguageChoice('English'), Lang.en);
      expect(parseLanguageChoice('English please.'), Lang.en);
      expect(parseLanguageChoice('Français'), Lang.fr);
      expect(parseLanguageChoice('En français, s’il vous plaît.'), Lang.fr);
      expect(parseLanguageChoice('French'), Lang.fr);
      expect(parseLanguageChoice('Anglais'), Lang.en);
    });
    test('language from how it sounded, only when Whisper was sure', () {
      expect(parseLanguageChoice('Bonjour', detected: 'fr', probability: 0.9), Lang.fr);
      expect(parseLanguageChoice('Hello', detected: 'en', probability: 0.9), Lang.en);
      expect(parseLanguageChoice('Bonjour', detected: 'fr', probability: 0.4), isNull);
      expect(parseLanguageChoice('Hola', detected: 'es', probability: 0.9), isNull);
    });
    test('naming both (the app\'s own prompt) is not an answer', () {
      expect(parseLanguageChoice('Say English, or dites Français.'), isNull);
    });
    test('yes / no, negations win', () {
      for (final y in ['Yes', 'I agree', 'Yes, I agree.', 'OK', 'Sure', 'Oui', "J'accepte", 'D’accord', 'Of course']) {
        expect(parseYesNo(y), isTrue, reason: y);
      }
      for (final n in ['No', "No, I don't agree.", 'I do not agree', 'Non', 'Pas d’accord', 'Non merci', 'Not now']) {
        expect(parseYesNo(n), isFalse, reason: n);
      }
      for (final u in ['What a nice day', 'Maybe', '']) {
        expect(parseYesNo(u), isNull, reason: u);
      }
    });
  });
}
