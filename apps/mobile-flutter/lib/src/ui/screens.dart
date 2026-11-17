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
const double kRowTarget = 76; // the action buttons on the assistance screen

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
    this.height = kTarget,
  });
  final String label;
  final String? hint;
  final IconData? icon;
  final VoidCallback? onPressed;
  final bool primary, danger;
  final bool? selected;
  final double height;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final style = (primary ? FilledButton.styleFrom : OutlinedButton.styleFrom)(
      minimumSize: Size.fromHeight(height),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      textStyle: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w600),
      backgroundColor: primary ? (danger ? cs.error : cs.primary) : null,
      foregroundColor: primary ? (danger ? cs.onError : cs.onPrimary) : (danger ? cs.error : null),
      side: primary ? null : BorderSide(color: danger ? cs.error : cs.outline, width: 2),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
    );
    final child = Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        if (icon != null) ...[ExcludeSemantics(child: Icon(icon, size: 30)), const SizedBox(width: 10)],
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
  const HearInstructionsButton({super.key, required this.text, this.label});
  final String text;
  final String? label;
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
      label: speaking ? s.t('welcome.stopHearing') : (widget.label ?? s.t('welcome.hear')),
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
    if (!s.obstacleChosen) return const ObstacleScreen();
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

/// Explicit opt-in for the obstacle cue, with its limits stated before the choice (default: off).
class ObstacleScreen extends StatelessWidget {
  const ObstacleScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final body = Theme.of(context).textTheme.titleMedium;
    return ScreenScaffold(
      title: s.t('obstacle.title'),
      children: [
        HearInstructionsButton(text: s.t('obstacle.instructions')),
        Text(s.t('obstacle.intro'), style: body),
        Text(s.t('obstacle.limits'), style: body?.copyWith(fontWeight: FontWeight.w600)),
        Text(s.t('obstacle.howToHold'), style: body),
        BigButton(
          primary: true,
          icon: Icons.vibration,
          label: s.t('obstacle.enable'),
          onPressed: () => s.chooseObstacleCues(true),
        ),
        BigButton(label: s.t('obstacle.skip'), onPressed: () => s.chooseObstacleCues(false)),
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

/// Voice-first screen. One very large button in the middle does the most likely thing for the current moment
/// (pause / listen again / stop talking / cancel); everything else is a few big, labelled buttons below it.
/// Nothing needs a gesture, precise aiming or sight: every action can also be said out loud.
class AssistanceScreen extends StatefulWidget {
  const AssistanceScreen({super.key, this.preview});
  final PreviewBuilder? preview;
  @override
  State<AssistanceScreen> createState() => _AssistanceScreenState();
}

class _AssistanceScreenState extends State<AssistanceScreen> {
  bool _dialogOpen = false;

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
          SizedBox(
            height: kTarget,
            child: TextButton(
              autofocus: true,
              onPressed: () => Navigator.pop(ctx, false),
              child: Text(s.t('common.cancel'), style: const TextStyle(fontSize: 20)),
            ),
          ),
          SizedBox(
            height: kTarget,
            child: TextButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(yes, style: const TextStyle(fontSize: 20)),
            ),
          ),
        ],
      ),
    );
    return r ?? false;
  }

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final on = s.assistanceOn;
    final call = s.rtc?.call ?? const CallInfo();
    final showCallPanel =
        on && (call.phase == CallPhase.active || (call.phase == CallPhase.ringing && call.initiator == 'phone'));
    final preview = on ? widget.preview?.call(context, s) : null;
    final labels = <String>[];
    String l(String key, [Map<String, Object?> args = const {}]) {
      final v = s.t(key, args);
      labels.add(v);
      return v;
    }

    final Widget body = !on
        ? _OffLayout(state: s, l: l)
        // a blind user cannot aim at a button: a tap ANYWHERE does the main action (pause / listen again / stop
        // talking / cancel); the real buttons below still win their own taps. With TalkBack on, the screen
        // reader's double-tap and the voice commands do the same.
        : GestureDetector(
            behavior: HitTestBehavior.opaque,
            excludeFromSemantics: true,
            onTap: showCallPanel ? null : s.mainAction,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (s.lastObstacle != null) _ObstacleBanner(text: s.lastObstacle!),
                _StatusBanner(state: s, preview: preview, l: l),
                const SizedBox(height: 12),
                Expanded(
                  child: showCallPanel ? _CallPanel(state: s, l: l) : _VoiceButton(state: s, l: l),
                ),
                const SizedBox(height: 12),
                if (s.lastAnswer != null) _AnswerStrip(state: s, l: l),
                Row(
                  children: [
                    Expanded(
                      child: BigButton(
                        height: kRowTarget,
                        icon: Icons.replay,
                        label: l('live.repeat'),
                        onPressed: s.lastAnswer == null ? null : s.repeatAnswer,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: BigButton(
                        height: kRowTarget,
                        icon: Icons.support_agent,
                        label: l('call.speak'),
                        hint: s.t('call.speakHint'),
                        onPressed: call.phase == CallPhase.idle ? s.requestCall : null,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                BigButton(
                  danger: true,
                  icon: Icons.stop_circle,
                  label: l('live.stop'),
                  onPressed: () async {
                    if (await _confirm(s.t('live.stop'), s.t('live.stopConfirm'), s.t('live.stopYes'))) {
                      await s.stopAssistance();
                    }
                  },
                ),
              ],
            ),
          );
    // what the screen reader may read aloud near the microphone: never mistaken for a question
    s.uiLabels
      ..clear()
      ..addAll(labels);
    return Scaffold(
      appBar: AppBar(
        title: Semantics(header: true, child: Text(s.t('app.title'))),
        actions: [
          IconButton(
            tooltip: s.t('settings.title'),
            iconSize: 34,
            constraints: const BoxConstraints(minWidth: 56, minHeight: 56),
            icon: const Icon(Icons.settings),
            onPressed: () =>
                Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const SettingsScreen())),
          ),
        ],
      ),
      // fills the screen on normal phones; scrolls instead of overflowing on very small ones / large fonts
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, box) => SingleChildScrollView(
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: box.maxHeight),
              child: IntrinsicHeight(
                child: Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 16), child: body),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _OffLayout extends StatelessWidget {
  const _OffLayout({required this.state, required this.l});
  final AppState state;
  final String Function(String key, [Map<String, Object?> args]) l;
  @override
  Widget build(BuildContext context) {
    final s = state;
    final cs = Theme.of(context).colorScheme;
    final tt = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l('home.off'), style: tt.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 12),
        Expanded(
          child: _GiantButton(
            color: cs.primary,
            onColor: cs.onPrimary,
            icon: Icons.play_circle_fill,
            label: s.starting ? l('home.starting') : l('home.start'),
            hint: s.t('home.startHint'),
            onTap: s.starting ? null : s.startAssistance,
          ),
        ),
        const SizedBox(height: 12),
        HearInstructionsButton(text: s.t('home.instructions'), label: l('home.howItWorks')),
        const SizedBox(height: 8),
        Text(s.t('live.screenOn'), style: tt.bodyLarge),
      ],
    );
  }
}

class _GiantButton extends StatelessWidget {
  const _GiantButton({
    required this.color,
    required this.onColor,
    required this.icon,
    required this.label,
    required this.onTap,
    this.hint,
    this.semanticsPrefix,
  });
  final Color color, onColor;
  final IconData icon;
  final String label;
  final String? hint, semanticsPrefix;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final tt = Theme.of(context).textTheme;
    return Semantics(
      button: true,
      enabled: onTap != null,
      label: semanticsPrefix == null ? label : '$semanticsPrefix. $label',
      hint: hint,
      excludeSemantics: true,
      child: Material(
        color: onTap == null ? color.withValues(alpha: 0.55) : color,
        borderRadius: BorderRadius.circular(32),
        child: InkWell(
          borderRadius: BorderRadius.circular(32),
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 160),
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(icon, size: 96, color: onColor),
                  const SizedBox(height: 16),
                  Text(
                    label,
                    textAlign: TextAlign.center,
                    style: tt.headlineMedium?.copyWith(color: onColor, fontWeight: FontWeight.w700),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _StatusBanner extends StatelessWidget {
  const _StatusBanner({required this.state, required this.preview, required this.l});
  final AppState state;
  final Widget? preview;
  final String Function(String key, [Map<String, Object?> args]) l;

  @override
  Widget build(BuildContext context) {
    final s = state;
    final cs = Theme.of(context).colorScheme;
    final tt = Theme.of(context).textTheme;
    final r = s.rtc;
    final conn = r == null
        ? null
        : switch (r.state) {
            RtcState.reconnecting => s.t('status.conn.reconnecting', {'n': r.attempt, 'max': r.maxAttempts}),
            RtcState.connecting || RtcState.idle => s.t('status.conn.connecting'),
            RtcState.failed => s.t('status.conn.failed'),
            _ => null,
          };
    final (title, icon) = switch (s.voice) {
      VoicePhase.listening => (l('voice.phase.listening'), Icons.hearing),
      VoicePhase.hearing => (l('voice.phase.hearing'), Icons.graphic_eq),
      VoicePhase.thinking => (l('voice.phase.thinking'), Icons.hourglass_top),
      VoicePhase.speaking => (l('voice.phase.speaking'), Icons.record_voice_over),
      VoicePhase.paused => (l('voice.phase.paused'), Icons.pause_circle),
      VoicePhase.inCall => (l('voice.phase.inCall'), Icons.call),
      VoicePhase.micDenied => (l('voice.phase.micDenied'), Icons.mic_off),
      VoicePhase.off => (conn ?? s.t('status.conn.connecting'), Icons.sync),
    };
    final sub = switch (s.voice) {
      VoicePhase.thinking when s.lastHeard != null => s.t('voice.sub.heard', {'q': s.lastHeard}),
      VoicePhase.listening || VoicePhase.hearing => s.guiding ? s.t('voice.sub.guiding') : s.t('voice.sub.listening'),
      VoicePhase.paused => s.t('voice.sub.paused'),
      VoicePhase.micDenied => s.t('voice.sub.micDenied'),
      VoicePhase.inCall => s.t('voice.sub.inCall'),
      _ => null,
    };
    final helper = r == null
        ? null
        : r.operatorsOnline > 0
        ? s.t('status.helper.online')
        : s.t('status.helper.none');
    final details = [
      if (conn != null && s.voice != VoicePhase.off) '${s.t('status.connection')}: $conn',
      if (helper != null) '${s.t('status.helper')}: $helper',
      '${s.t('status.obstacle')}: ${s.obstacleCues ? s.t('common.on') : s.t('common.off')}',
    ];
    return Card(
      margin: EdgeInsets.zero,
      color: cs.secondaryContainer,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ExcludeSemantics(child: Icon(icon, size: 40, color: cs.onSecondaryContainer)),
            const SizedBox(width: 12),
            Expanded(
              child: MergeSemantics(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: tt.headlineSmall?.copyWith(fontWeight: FontWeight.w700, color: cs.onSecondaryContainer),
                    ),
                    if (sub != null)
                      Text(
                        sub,
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                        style: tt.titleMedium?.copyWith(color: cs.onSecondaryContainer),
                      ),
                    const SizedBox(height: 4),
                    Text(details.join(' · '), style: tt.bodyMedium?.copyWith(color: cs.onSecondaryContainer)),
                  ],
                ),
              ),
            ),
            if (preview != null) ...[
              const SizedBox(width: 10),
              ExcludeSemantics(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: SizedBox(width: 64, height: 96, child: preview),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _VoiceButton extends StatelessWidget {
  const _VoiceButton({required this.state, required this.l});
  final AppState state;
  final String Function(String key, [Map<String, Object?> args]) l;

  @override
  Widget build(BuildContext context) {
    final s = state;
    final cs = Theme.of(context).colorScheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final amber = const Color(0xFFF2B33D);
    final navyInk = const Color(0xFF0E1A2B);
    final (label, hint, icon, bg, fg) = switch (s.voice) {
      VoicePhase.speaking => (
        l('voice.btn.stopTalking'),
        s.t('voice.btn.hint.stopTalking'),
        Icons.stop_circle,
        amber,
        navyInk,
      ),
      VoicePhase.thinking => (l('voice.btn.cancel'), s.t('voice.btn.hint.cancel'), Icons.close, cs.outline, cs.surface),
      VoicePhase.listening || VoicePhase.hearing => (
        l('voice.btn.pause'),
        s.t('voice.btn.hint.pause'),
        s.voice == VoicePhase.hearing ? Icons.graphic_eq : Icons.mic,
        dark ? amber : cs.primary,
        dark ? navyInk : cs.onPrimary,
      ),
      VoicePhase.paused || VoicePhase.micDenied => (
        l('voice.btn.resume'),
        s.t('voice.btn.hint.resume'),
        Icons.mic_none,
        dark ? amber : cs.primary,
        dark ? navyInk : cs.onPrimary,
      ),
      VoicePhase.off || VoicePhase.inCall => (
        l('voice.btn.resume'),
        s.t('voice.btn.hint.resume'),
        Icons.mic_none,
        cs.outline,
        cs.surface,
      ),
    };
    final title = switch (s.voice) {
      VoicePhase.listening => s.t('voice.phase.listening'),
      VoicePhase.hearing => s.t('voice.phase.hearing'),
      VoicePhase.thinking => s.t('voice.phase.thinking'),
      VoicePhase.speaking => s.t('voice.phase.speaking'),
      VoicePhase.paused => s.t('voice.phase.paused'),
      VoicePhase.micDenied => s.t('voice.phase.micDenied'),
      _ => null,
    };
    return _GiantButton(
      color: bg,
      onColor: fg,
      icon: icon,
      label: label,
      hint: hint,
      semanticsPrefix: title,
      onTap: s.voice == VoicePhase.off || s.voice == VoicePhase.inCall ? null : s.mainAction,
    );
  }
}

class _AnswerStrip extends StatelessWidget {
  const _AnswerStrip({required this.state, required this.l});
  final AppState state;
  final String Function(String key, [Map<String, Object?> args]) l;
  @override
  Widget build(BuildContext context) {
    final a = state.lastAnswer!;
    final tt = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: MergeSemantics(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              a.abstained
                  ? '${state.t('live.lastAnswer')} (${state.t('answer.uncertain')})'
                  : state.t('live.lastAnswer'),
              style: tt.titleMedium?.copyWith(fontWeight: FontWeight.w700),
            ),
            Text(a.text, maxLines: 3, overflow: TextOverflow.ellipsis, style: tt.titleLarge),
            if (state.answerVoiceMissing) Text(state.t('answer.noVoice'), style: tt.bodyMedium),
          ],
        ),
      ),
    );
  }
}

class _ObstacleBanner extends StatelessWidget {
  const _ObstacleBanner({required this.text});
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    // announced (assertive) and spoken by AppState already; here only for low vision
    child: ExcludeSemantics(
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: const Color(0xFFF2B33D),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: const Color(0xFF0E1A2B), width: 3),
        ),
        child: Row(
          children: [
            const Icon(Icons.warning_amber_rounded, size: 40, color: Color(0xFF0E1A2B)),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                text,
                style: Theme.of(context).textTheme.titleLarge
                    ?.copyWith(color: const Color(0xFF0E1A2B), fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

class _CallPanel extends StatelessWidget {
  const _CallPanel({required this.state, required this.l});
  final AppState state;
  final String Function(String key, [Map<String, Object?> args]) l;
  @override
  Widget build(BuildContext context) {
    final r = state.rtc!;
    final c = r.call;
    final tt = Theme.of(context).textTheme;
    final cs = Theme.of(context).colorScheme;
    final ringingOut = c.phase == CallPhase.ringing && c.initiator == 'phone';
    return Semantics(
      container: true,
      label: ringingOut ? state.t('call.calling') : state.t('call.activeWith', {'who': c.operatorName}),
      child: Card(
        margin: EdgeInsets.zero,
        color: cs.secondaryContainer,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ExcludeSemantics(
                child: Text(
                  ringingOut ? state.t('call.calling') : state.t('call.activeWith', {'who': c.operatorName}),
                  style: tt.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(height: 16),
              if (ringingOut)
                Expanded(
                  child: BigButton(
                    primary: true,
                    danger: true,
                    icon: Icons.call_end,
                    label: l('call.cancel'),
                    onPressed: state.endCallButton,
                  ),
                )
              else ...[
                Expanded(
                  child: BigButton(
                    icon: r.userMuted ? Icons.mic : Icons.mic_off,
                    label: r.userMuted ? l('call.unmute') : l('call.mute'),
                    selected: r.userMuted,
                    onPressed: state.toggleMute,
                  ),
                ),
                const SizedBox(height: 12),
                Expanded(
                  child: BigButton(
                    primary: true,
                    danger: true,
                    icon: Icons.call_end,
                    label: l('call.end'),
                    onPressed: state.endCallButton,
                  ),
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
        HearInstructionsButton(text: s.t('voice.help'), label: s.t('home.howItWorks')),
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
          value: s.obstacleCues,
          onChanged: s.setObstacleCues,
          title: Text(s.t('settings.obstacle'), style: tt.titleMedium),
          subtitle: Text(s.t('settings.obstacleHint')),
        ),
        SwitchListTile(
          value: s.locationSharing,
          onChanged: (v) async {
            final ok = await s.setLocationSharing(v);
            if (!ok && v) s.announce(s.t('sense.locationUnavailable'), critical: true);
          },
          title: Text(s.t('settings.location'), style: tt.titleMedium),
          subtitle: Text(s.t('settings.locationHint')),
        ),
        if (s.capabilities != null)
          Text(
            s.t('settings.sensors', {
              'gps': s.capabilities!.gps ? s.t('common.on') : s.t('common.off'),
              'compass': s.capabilities!.compass ? s.t('common.yes') : s.t('common.no'),
              'baro': s.capabilities!.barometer ? s.t('common.yes') : s.t('common.no'),
              'gyro': s.capabilities!.gyro ? s.t('common.yes') : s.t('common.no'),
              'tof': s.capabilities!.tof ? s.t('settings.tofFound') : s.t('common.no'),
            }),
            style: tt.bodyMedium,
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
