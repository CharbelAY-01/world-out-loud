import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';

import '../app_state.dart';
import '../l10n.dart';
import '../rtc/rtc_controller.dart';

/// Optional camera preview slot (the real app passes an RTCVideoView; tests pass nothing).
typedef PreviewBuilder = Widget? Function(BuildContext context, AppState s);

// ---------------------------------------------------------------------------------------------- shared widgets

const double kTarget = 64; // large touch targets (well above the 48 dp minimum)

class BigButton extends StatelessWidget {
  const BigButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.icon,
    this.hint,
    this.primary = false,
    this.danger = false,
    this.selected,
  });
  final String label;
  final String? hint;
  final IconData? icon;
  final VoidCallback? onPressed;
  final bool primary, danger;
  final bool? selected;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final style = (primary ? FilledButton.styleFrom : OutlinedButton.styleFrom)(
      minimumSize: const Size.fromHeight(kTarget),
      textStyle: Theme.of(context).textTheme.titleLarge,
      backgroundColor: primary ? (danger ? cs.error : cs.primary) : null,
      foregroundColor: primary ? (danger ? cs.onError : cs.onPrimary) : (danger ? cs.error : null),
      side: primary ? null : BorderSide(color: danger ? cs.error : cs.outline, width: 2),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
    );
    final child = Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        if (icon != null) ...[ExcludeSemantics(child: Icon(icon, size: 28)), const SizedBox(width: 12)],
        Flexible(child: Text(label, textAlign: TextAlign.center)),
      ],
    );
    return Semantics(
      hint: hint,
      selected: selected,
      button: true,
      excludeSemantics: false,
      child: primary
          ? FilledButton(onPressed: onPressed, style: style, child: child)
          : OutlinedButton(onPressed: onPressed, style: style, child: child),
    );
  }
}

class HearInstructionsButton extends StatefulWidget {
  const HearInstructionsButton({super.key, required this.text});
  final String text;
  @override
  State<HearInstructionsButton> createState() => _HearInstructionsButtonState();
}

class _HearInstructionsButtonState extends State<HearInstructionsButton> {
  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final speaking = s.speaker.speaking;
    return BigButton(
      icon: speaking ? Icons.stop : Icons.volume_up,
      label: s.t(speaking ? 'welcome.stopHearing' : 'welcome.hear'),
      onPressed: () async {
        await s.hearInstructions(widget.text);
        if (mounted) setState(() {});
      },
    );
  }
}

/// Gives the screen a heading that screen readers announce when the screen opens.
class ScreenScaffold extends StatelessWidget {
  const ScreenScaffold({super.key, required this.title, required this.children, this.actions});
  final String title;
  final List<Widget> children;
  final List<Widget>? actions;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Semantics(header: true, child: Text(title)),
      actions: actions,
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [for (final w in children) Padding(padding: const EdgeInsets.only(bottom: 16), child: w)],
      ),
    ),
  );
}

class AppScope extends InheritedNotifier<AppState> {
  const AppScope({super.key, required AppState state, required super.child}) : super(notifier: state);
  static AppState of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<AppScope>()!.notifier!;
}

/// Sends app announcements to the screen reader (TalkBack / VoiceOver) as polite or assertive messages.
class Announcer extends StatefulWidget {
  const Announcer({super.key, required this.child});
  final Widget child;
  @override
  State<Announcer> createState() => _AnnouncerState();
}

class _AnnouncerState extends State<Announcer> {
  StreamSubscription<Announcement>? _sub;
  AppState? _state;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final s = AppScope.of(context);
    if (!identical(s, _state)) {
      _sub?.cancel();
      _state = s;
      _sub = s.announcements.listen((a) {
        if (!mounted) return;
        // ignore: deprecated_member_use
        SemanticsService.announce(
          a.text,
          Directionality.of(context),
          assertiveness: a.critical ? Assertiveness.assertive : Assertiveness.polite,
        );
      });
    }
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

// ---------------------------------------------------------------------------------------------- root

class AppRoot extends StatelessWidget {
  const AppRoot({super.key, this.preview});
  final PreviewBuilder? preview;

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    if (!s.loaded) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    if (!s.langChosen) return const LanguageScreen();
    if (!s.consented) return const ConsentScreen();
    if (!s.paired) return const PairScreen();
    return AssistanceScreen(preview: preview);
  }
}

// ---------------------------------------------------------------------------------------------- onboarding

class LanguageScreen extends StatelessWidget {
  const LanguageScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    return ScreenScaffold(
      title: s.t('lang.title'),
      children: [
        Text(s.t('lang.intro'), style: Theme.of(context).textTheme.titleMedium),
        HearInstructionsButton(text: s.t('lang.instructions')),
        BigButton(
          label: 'English',
          selected: s.lang == Lang.en,
          primary: s.lang == Lang.en,
          onPressed: () => s.chooseLanguage(Lang.en),
        ),
        BigButton(
          label: 'Français',
          selected: s.lang == Lang.fr,
          primary: s.lang == Lang.fr,
          onPressed: () => s.chooseLanguage(Lang.fr),
        ),
      ],
    );
  }
}

class ConsentScreen extends StatefulWidget {
  const ConsentScreen({super.key});
  @override
  State<ConsentScreen> createState() => _ConsentScreenState();
}

class _ConsentScreenState extends State<ConsentScreen> {
  bool agreed = false;
  String? error;

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final body = Theme.of(context).textTheme.titleMedium;
    return ScreenScaffold(
      title: s.t('consent.title'),
      children: [
        HearInstructionsButton(text: s.t('consent.instructions')),
        for (final k in [
          'consent.helper',
          'consent.record',
          'consent.mic',
          'consent.retention',
          'consent.faces',
          'consent.people',
        ])
          Text(s.t(k), style: body),
        MergeSemantics(
          child: CheckboxListTile(
            value: agreed,
            onChanged: (v) => setState(() {
              agreed = v ?? false;
              error = null;
            }),
            title: Text(s.t('consent.checkbox'), style: body),
            controlAffinity: ListTileControlAffinity.leading,
            contentPadding: EdgeInsets.zero,
          ),
        ),
        if (error != null)
          Semantics(
            liveRegion: true,
            child: Text(error!, style: body?.copyWith(color: Theme.of(context).colorScheme.error)),
          ),
        BigButton(
          primary: true,
          label: s.t('consent.accept'),
          onPressed: () {
            if (!agreed) {
              setState(() => error = s.t('consent.mustAgree'));
              s.announce(s.t('consent.mustAgree'), critical: true, speak: false);
              return;
            }
            s.acceptConsent();
          },
        ),
      ],
    );
  }
}

class PairScreen extends StatefulWidget {
  const PairScreen({super.key});
  @override
  State<PairScreen> createState() => _PairScreenState();
}

class _PairScreenState extends State<PairScreen> {
  final server = TextEditingController();
  final code = TextEditingController();
  final name = TextEditingController();
  String? error;
  bool busy = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final s = AppScope.of(context);
    if (server.text.isEmpty) server.text = s.server;
    if (name.text.isEmpty) name.text = s.t('pair.nameDefault');
  }

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    return ScreenScaffold(
      title: s.t('pair.title'),
      children: [
        Text(s.t('pair.intro'), style: Theme.of(context).textTheme.titleMedium),
        TextField(
          controller: server,
          keyboardType: TextInputType.url,
          autocorrect: false,
          decoration: InputDecoration(
            labelText: s.t('pair.server'),
            helperText: s.t('pair.serverHint'),
            border: const OutlineInputBorder(),
          ),
        ),
        TextField(
          controller: code,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
          style: Theme.of(context).textTheme.headlineSmall,
          decoration: InputDecoration(
            labelText: s.t('pair.code'),
            helperText: s.t('pair.codeHint'),
            border: const OutlineInputBorder(),
          ),
        ),
        TextField(
          controller: name,
          decoration: InputDecoration(labelText: s.t('pair.name'), border: const OutlineInputBorder()),
        ),
        if (error != null)
          Semantics(
            liveRegion: true,
            child: Text(error!, style: TextStyle(color: Theme.of(context).colorScheme.error, fontSize: 18)),
          ),
        BigButton(
          primary: true,
          label: busy ? s.t('home.starting') : s.t('pair.submit'),
          onPressed: busy
              ? null
              : () async {
                  setState(() {
                    busy = true;
                    error = null;
                  });
                  final err = await s.pair(server.text, code.text, name.text);
                  if (!mounted) return;
                  setState(() {
                    busy = false;
                    error = err;
                  });
                  if (err != null) s.announce(err, critical: true, speak: false);
                },
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------------------------- assistance

class AssistanceScreen extends StatefulWidget {
  const AssistanceScreen({super.key, this.preview});
  final PreviewBuilder? preview;
  @override
  State<AssistanceScreen> createState() => _AssistanceScreenState();
}

class _AssistanceScreenState extends State<AssistanceScreen> {
  bool _dialogOpen = false;
  final question = TextEditingController();
  bool showMore = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final s = AppScope.of(context);
    final c = s.rtc?.call;
    final ringingIn = c != null && c.phase == CallPhase.ringing && c.initiator == 'operator';
    if (ringingIn && !_dialogOpen) {
      _dialogOpen = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _showIncoming(s));
    }
  }

  Future<void> _showIncoming(AppState s) async {
    final name = s.rtc?.call.operatorName ?? 'your helper';
    final title = s.t('call.incomingTitle', {'name': name.isEmpty ? name : name[0].toUpperCase() + name.substring(1)});
    await showDialog<void>(
      context: context,
      barrierDismissible: false, // never accepted or declined by accident
      builder: (ctx) => _IncomingCallDialog(state: s, title: title),
    );
    _dialogOpen = false;
  }

  Future<bool> _confirm(String title, String body, String yes) async {
    final s = AppScope.of(context);
    final r = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Semantics(header: true, child: Text(title)),
        content: Text(body, style: Theme.of(ctx).textTheme.titleMedium),
        actions: [
          TextButton(autofocus: true, onPressed: () => Navigator.pop(ctx, false), child: Text(s.t('common.cancel'))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(yes)),
        ],
      ),
    );
    return r ?? false;
  }

  String _phaseText(AppState s) => switch (s.askPhase) {
    AskPhase.idle => s.t('ask.phase.idle'),
    AskPhase.listening => s.t('ask.phase.listening'),
    AskPhase.transcribing => s.t('ask.phase.transcribing'),
    AskPhase.answering => s.t('ask.phase.answering'),
    AskPhase.speaking => s.t('ask.phase.speaking'),
    AskPhase.done => s.t('ask.phase.done'),
    AskPhase.error => s.askError ?? s.t('ask.phase.error'),
  };

  String _connText(AppState s) {
    final r = s.rtc;
    if (r == null) return s.t('status.conn.off');
    return switch (r.state) {
      RtcState.live => s.t('status.conn.live'),
      RtcState.reconnecting => s.t('status.conn.reconnecting', {'n': r.attempt, 'max': r.maxAttempts}),
      RtcState.failed => s.t('status.conn.failed'),
      RtcState.stopped || RtcState.idle => s.t('status.conn.off'),
      RtcState.connecting => s.t('status.conn.connecting'),
    };
  }

  String _micText(AppState s) {
    if (s.askPhase == AskPhase.listening) return s.t('status.mic.ai');
    return switch (s.rtc?.callMic ?? CallMic.off) {
      CallMic.on => s.t('status.mic.call'),
      CallMic.muted => s.t('status.mic.callMuted'),
      CallMic.starting => s.t('status.mic.callStarting'),
      CallMic.denied => s.t('status.mic.callDenied'),
      CallMic.pausedForAi => s.t('status.mic.ai'),
      CallMic.off => s.t('status.mic.off'),
    };
  }

  String _helperText(AppState s) {
    final r = s.rtc;
    if (r == null) return s.t('status.helper.none');
    if (r.call.phase == CallPhase.active) return s.t('status.helper.onCall', {'name': r.call.operatorName});
    return r.operatorsOnline > 0 ? s.t('status.helper.online') : s.t('status.helper.none');
  }

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final r = s.rtc;
    final call = r?.call ?? const CallInfo();
    final tt = Theme.of(context).textTheme;
    final on = s.assistanceOn;
    final preview = on ? widget.preview?.call(context, s) : null;
    return ScreenScaffold(
      title: s.t('home.title'),
      actions: [
        IconButton(
          tooltip: s.t('settings.title'),
          iconSize: 32,
          icon: const Icon(Icons.settings),
          onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const SettingsScreen())),
        ),
      ],
      children: [
        // status list: each line is one screen-reader item, e.g. "Microphone: off"
        Semantics(
          container: true,
          label: s.t('status.title'),
          child: Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final (k, v) in [
                    ('status.connection', _connText(s)),
                    ('status.camera', (r != null && on) ? s.t('common.on') : s.t('common.off')),
                    ('status.mic', _micText(s)),
                    ('status.helper', _helperText(s)),
                  ])
                    MergeSemantics(child: Text('${s.t(k)}: $v', style: tt.titleMedium)),
                ],
              ),
            ),
          ),
        ),
        if (preview != null) ExcludeSemantics(child: SizedBox(height: 180, child: preview)),
        if (!on) ...[
          BigButton(
            primary: true,
            icon: Icons.videocam,
            label: s.starting ? s.t('home.starting') : s.t('home.start'),
            hint: s.t('home.startHint'),
            onPressed: s.starting ? null : s.startAssistance,
          ),
          Text(s.t('live.screenOn'), style: tt.bodyLarge),
        ] else ...[
          if (call.phase != CallPhase.idle && !(call.phase == CallPhase.ringing && call.initiator == 'operator'))
            _CallRegion(state: s),
          BigButton(
            primary: true,
            icon: s.askPhase == AskPhase.listening ? Icons.send : Icons.mic,
            label: s.askPhase == AskPhase.listening ? s.t('ask.buttonStop') : s.t('ask.button'),
            hint: s.t('ask.hint'),
            onPressed: (s.askPhase == AskPhase.transcribing || s.askPhase == AskPhase.answering) ? null : s.toggleAsk,
          ),
          Semantics(liveRegion: true, child: Text(_phaseText(s), style: tt.titleMedium)),
          if (s.lastAnswer != null) _AnswerCard(state: s),
          if (call.phase == CallPhase.idle)
            BigButton(
              icon: Icons.support_agent,
              label: s.t('call.speak'),
              hint: s.t('call.speakHint'),
              onPressed: s.requestCall,
            ),
          if (s.lastAnswer != null)
            BigButton(icon: Icons.replay, label: s.t('live.repeatAnswer'), onPressed: s.repeatAnswer),
          BigButton(
            icon: showMore ? Icons.expand_less : Icons.expand_more,
            label: s.t('live.more'),
            selected: showMore,
            onPressed: () => setState(() => showMore = !showMore),
          ),
          if (showMore) ...[
            TextField(
              controller: question,
              textInputAction: TextInputAction.send,
              onSubmitted: (v) {
                s.askText(v);
                question.clear();
              },
              decoration: InputDecoration(
                labelText: s.t('ask.textLabel'),
                hintText: s.t('ask.textPlaceholder'),
                border: const OutlineInputBorder(),
              ),
            ),
            BigButton(
              label: s.t('ask.send'),
              onPressed: () {
                s.askText(question.text);
                question.clear();
              },
            ),
          ],
          BigButton(
            danger: true,
            icon: Icons.stop_circle,
            label: s.t('live.stop'),
            onPressed: () async {
              if (await _confirm(s.t('live.stop'), s.t('live.stopConfirm'), s.t('live.stopYes'))) {
                await s.stopAssistance();
              }
            },
          ),
        ],
      ],
    );
  }
}

class _AnswerCard extends StatelessWidget {
  const _AnswerCard({required this.state});
  final AppState state;
  @override
  Widget build(BuildContext context) {
    final a = state.lastAnswer!;
    final tt = Theme.of(context).textTheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Semantics(
              header: true,
              child: Text(
                a.abstained ? '${state.t('answer.title')} — ${state.t('answer.uncertain')}' : state.t('answer.title'),
                style: tt.titleLarge,
              ),
            ),
            if (state.lastQuestion != null)
              Text(state.t('ask.youAsked', {'q': state.lastQuestion}), style: tt.bodyLarge),
            const SizedBox(height: 8),
            Text(a.text, style: tt.headlineSmall),
            if (state.answerVoiceMissing) Text(state.t('answer.noVoice'), style: tt.bodyMedium),
          ],
        ),
      ),
    );
  }
}

class _CallRegion extends StatelessWidget {
  const _CallRegion({required this.state});
  final AppState state;
  @override
  Widget build(BuildContext context) {
    final r = state.rtc!;
    final c = r.call;
    final tt = Theme.of(context).textTheme;
    final ringingOut = c.phase == CallPhase.ringing && c.initiator == 'phone';
    return Semantics(
      container: true,
      label: state.t('call.activeWith', {'who': c.operatorName}),
      child: Card(
        color: Theme.of(context).colorScheme.secondaryContainer,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                ringingOut ? state.t('call.calling') : state.t('call.activeWith', {'who': c.operatorName}),
                style: tt.titleLarge,
              ),
              const SizedBox(height: 12),
              if (ringingOut)
                BigButton(danger: true, icon: Icons.call_end, label: state.t('call.cancel'), onPressed: state.endCall)
              else ...[
                BigButton(
                  icon: r.userMuted ? Icons.mic : Icons.mic_off,
                  label: r.userMuted ? state.t('call.unmute') : state.t('call.mute'),
                  selected: r.userMuted,
                  onPressed: state.toggleMute,
                ),
                const SizedBox(height: 12),
                BigButton(
                  primary: true,
                  danger: true,
                  icon: Icons.call_end,
                  label: state.t('call.end'),
                  onPressed: state.endCall,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _IncomingCallDialog extends StatefulWidget {
  const _IncomingCallDialog({required this.state, required this.title});
  final AppState state;
  final String title;
  @override
  State<_IncomingCallDialog> createState() => _IncomingCallDialogState();
}

class _IncomingCallDialogState extends State<_IncomingCallDialog> {
  @override
  void initState() {
    super.initState();
    widget.state.addListener(_maybeClose);
  }

  bool _closed = false;

  void _maybeClose() {
    final c = widget.state.rtc?.call;
    // the ring ended (accepted, declined, timed out, helper cancelled, connection lost): close the dialog ONCE
    if (_closed || !mounted || (c != null && c.phase == CallPhase.ringing)) return;
    _closed = true;
    widget.state.removeListener(_maybeClose);
    Navigator.of(context).pop();
  }

  @override
  void dispose() {
    widget.state.removeListener(_maybeClose);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.state;
    return AlertDialog(
      semanticLabel: '${widget.title}. ${s.t('call.incomingBody')}',
      title: Text(widget.title),
      content: Text(s.t('call.incomingBody'), style: Theme.of(context).textTheme.titleMedium),
      actionsAlignment: MainAxisAlignment.spaceBetween,
      actions: [
        SizedBox(
          height: kTarget,
          child: OutlinedButton(
            onPressed: s.declineCall,
            child: Text(s.t('call.decline'), style: const TextStyle(fontSize: 20)),
          ),
        ),
        SizedBox(
          height: kTarget,
          child: FilledButton(
            onPressed: s.acceptCall,
            child: Text(s.t('call.accept'), style: const TextStyle(fontSize: 20)),
          ),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------------------------- settings

class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final tt = Theme.of(context).textTheme;
    Future<bool> confirm(String title, String body, String yes) async =>
        await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(title),
            content: Text(body, style: tt.titleMedium),
            actions: [
              TextButton(
                autofocus: true,
                onPressed: () => Navigator.pop(ctx, false),
                child: Text(s.t('common.cancel')),
              ),
              TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(yes)),
            ],
          ),
        ) ??
        false;
    return ScreenScaffold(
      title: s.t('settings.title'),
      children: [
        Semantics(header: true, child: Text(s.t('settings.language'), style: tt.titleLarge)),
        BigButton(
          label: 'English',
          selected: s.lang == Lang.en,
          primary: s.lang == Lang.en,
          onPressed: () => s.chooseLanguage(Lang.en),
        ),
        BigButton(
          label: 'Français',
          selected: s.lang == Lang.fr,
          primary: s.lang == Lang.fr,
          onPressed: () => s.chooseLanguage(Lang.fr),
        ),
        SwitchListTile(
          value: s.speakAnswers,
          onChanged: s.setSpeakAnswers,
          title: Text(s.t('settings.speakAnswers'), style: tt.titleMedium),
          subtitle: Text(s.t('settings.speakAnswersHint')),
        ),
        SwitchListTile(
          value: s.speakStatus,
          onChanged: s.setSpeakStatus,
          title: Text(s.t('settings.speakStatus'), style: tt.titleMedium),
          subtitle: Text(s.t('settings.speakStatusHint')),
        ),
        MergeSemantics(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(s.t('settings.speechRate'), style: tt.titleMedium),
              Slider(value: s.speechRate, min: 0.3, max: 0.8, divisions: 5, onChanged: s.setSpeechRate),
            ],
          ),
        ),
        Text(s.t('privacy.noFaces'), style: tt.bodyLarge),
        Text(s.t('privacy.noAudio'), style: tt.bodyLarge),
        if (s.server.isNotEmpty) Text('${s.t('pair.server')}: ${s.server}', style: tt.bodyMedium),
        BigButton(
          danger: true,
          icon: Icons.delete_forever,
          label: s.t('privacy.erase'),
          onPressed: () async {
            if (await confirm(s.t('privacy.eraseConfirmTitle'), s.t('privacy.eraseConfirm'), s.t('privacy.eraseYes'))) {
              final msg = await s.eraseSession();
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
              }
            }
          },
        ),
        BigButton(
          danger: true,
          icon: Icons.link_off,
          label: s.t('privacy.unpair'),
          onPressed: () async {
            if (await confirm(s.t('privacy.unpair'), s.t('privacy.unpairConfirm'), s.t('privacy.unpair'))) {
              await s.unpair();
              if (context.mounted) Navigator.of(context).popUntil((r) => r.isFirst);
            }
          },
        ),
      ],
    );
  }
}
