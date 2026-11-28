import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';

import '../app_state.dart';
import '../l10n.dart';
import '../rtc/rtc_controller.dart';
import 'motion.dart';
import 'theme.dart';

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
    final p = Palette.of(context);
    // primary: filled accent; secondary: accent tint; destructive: red tint (or filled red when primary)
    final (bg, fg) = primary
        ? (danger ? (p.danger, p.onDanger) : (p.accent, p.onAccent))
        : (danger ? (p.dangerTint, p.danger) : (p.tint, p.accentText));
    final style = FilledButton.styleFrom(
      minimumSize: Size.fromHeight(height),
      padding: const EdgeInsets.symmetric(horizontal: Space.lg, vertical: Space.sm),
      textStyle: Theme.of(context).textTheme.titleLarge?.copyWith(fontSize: 22, fontWeight: FontWeight.w600),
      backgroundColor: bg,
      foregroundColor: fg,
      disabledBackgroundColor: p.highContrast ? p.bg : p.surface2,
      disabledForegroundColor: p.highContrast ? p.text.withValues(alpha: 0.5) : p.muted,
      elevation: 0,
      side: p.highContrast ? BorderSide(color: danger && !primary ? p.danger : p.text, width: 3) : BorderSide.none,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Radii.control)),
    );
    final child = Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        if (icon != null) ...[ExcludeSemantics(child: Icon(icon, size: 28)), const SizedBox(width: Space.md)],
        Flexible(child: Text(label, textAlign: TextAlign.center)),
      ],
    );
    return Semantics(
      hint: hint,
      selected: selected,
      button: true,
      excludeSemantics: false,
      child: PressScale(
        enabled: onPressed != null,
        child: FilledButton(onPressed: onPressed, style: style, child: child),
      ),
    );
  }
}

/// Large, left-aligned, bold screen title (announced as a heading).
class LargeTitle extends StatelessWidget {
  const LargeTitle(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) {
    final tt = Theme.of(context).textTheme;
    final narrow = MediaQuery.sizeOf(context).width < 360;
    return Semantics(header: true, child: Text(text, style: narrow ? tt.headlineMedium : tt.headlineLarge));
  }
}

/// A group of related content on one rounded surface (never nested inside another group).
class Group extends StatelessWidget {
  const Group({
    super.key,
    required this.children,
    this.padding = const EdgeInsets.all(Space.lg),
    this.spacing = Space.md,
  });
  final List<Widget> children;
  final EdgeInsetsGeometry padding;
  final double spacing;
  @override
  Widget build(BuildContext context) => Card(
    clipBehavior: Clip.antiAlias,
    child: Padding(
      padding: padding,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, spacing: spacing, children: children),
    ),
  );
}

/// Status bar icons that match the (transparent, background-coloured) top of every screen.
class _SystemBars extends StatelessWidget {
  const _SystemBars({required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => AnnotatedRegion<SystemUiOverlayStyle>(
    value: Theme.of(context).brightness == Brightness.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
    child: child,
  );
}

/// Danger-coloured text for the "yes" of a destructive confirmation.
ButtonStyle _destructiveText(BuildContext context) =>
    TextButton.styleFrom(foregroundColor: Palette.of(context).danger, minimumSize: const Size(64, kTarget));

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
  Widget build(BuildContext context) {
    // a bar only when it carries something (back button / actions); the title itself is a large heading
    final showBar = (ModalRoute.of(context)?.canPop ?? false) || actions != null;
    return _SystemBars(
      child: Scaffold(
        appBar: showBar ? AppBar(actions: actions) : null,
        body: SafeArea(
          child: FadeRise(
            child: ListView(
              padding: EdgeInsets.fromLTRB(Space.lg, showBar ? Space.xs : Space.lg, Space.lg, Space.xxl),
              children: [
                Padding(
                  padding: const EdgeInsets.only(bottom: Space.lg),
                  child: LargeTitle(title),
                ),
                for (final w in children)
                  Padding(
                    padding: const EdgeInsets.only(bottom: Space.lg),
                    child: w,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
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

/// Pairing comes first (the helper approves on the laptop; nothing is listened to before), then the spoken
/// setup (language, consent, obstacle warnings), then assistance - which starts by itself whenever the app is
/// opened or comes back to the foreground.
class AppRoot extends StatefulWidget {
  const AppRoot({super.key, this.preview});
  final PreviewBuilder? preview;
  @override
  State<AppRoot> createState() => _AppRootState();
}

class _AppRootState extends State<AppRoot> with WidgetsBindingObserver {
  AppState? _state;
  bool _wasLoaded = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final s = AppScope.of(context);
    _state = s;
    if (s.loaded && !_wasLoaded) {
      _wasLoaded = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => s.appOpened());
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState st) {
    final s = _state;
    if (s == null) return;
    if (st == AppLifecycleState.resumed) unawaited(s.appOpened());
    if (st == AppLifecycleState.paused) unawaited(s.appBackgrounded());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    if (!s.loaded) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    if (!s.paired) return const PairScreen();
    if (!s.langChosen) return const LanguageScreen();
    if (!s.consented) return const ConsentScreen();
    if (!s.obstacleChosen) return const ObstacleScreen();
    return AssistanceScreen(preview: widget.preview);
  }
}

/// What the app is asking out loud right now, in large text for a sighted helper (the blind user hears it).
class VoicePromptCard extends StatelessWidget {
  const VoicePromptCard({super.key});
  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    final prompt = s.setupPrompt;
    if (prompt == null) return const SizedBox.shrink();
    final tt = Theme.of(context).textTheme;
    final p = Palette.of(context);
    return Group(
      children: [
        Row(
          children: [
            ExcludeSemantics(
              child: Icon(s.setupListening ? Icons.hearing : Icons.record_voice_over, color: p.accentText),
            ),
            const SizedBox(width: Space.sm),
            Expanded(
              child: Text(
                s.setupListening ? s.t('setup.listening') : s.t('voice.phase.speaking'),
                style: tt.titleMedium?.copyWith(color: p.accentText, fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ),
        Text(prompt, style: tt.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        Text(s.t('setup.youCanSay'), style: tt.bodyLarge?.copyWith(color: p.muted)),
      ],
    );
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
        const VoicePromptCard(),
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
        const VoicePromptCard(),
        HearInstructionsButton(text: s.t('consent.instructions')),
        Group(
          children: [
            for (final k in [
              'consent.helper',
              'consent.record',
              'consent.mic',
              'consent.retention',
              'consent.faces',
              'consent.people',
            ])
              Text(s.t(k), style: body),
          ],
        ),
        Group(
          padding: const EdgeInsets.symmetric(vertical: Space.xs),
          children: [
            MergeSemantics(
              child: CheckboxListTile(
                value: agreed,
                onChanged: (v) => setState(() {
                  agreed = v ?? false;
                  error = null;
                }),
                title: Text(s.t('consent.checkbox'), style: body?.copyWith(fontWeight: FontWeight.w600)),
                controlAffinity: ListTileControlAffinity.leading,
                contentPadding: const EdgeInsets.symmetric(horizontal: Space.sm),
              ),
            ),
          ],
        ),
        if (error != null)
          Semantics(
            liveRegion: true,
            child: Text(
              error!,
              style: body?.copyWith(color: Theme.of(context).colorScheme.error, fontWeight: FontWeight.w600),
            ),
          ),
        BigButton(
          primary: true,
          label: s.t('consent.accept'),
          onPressed: () {
            if (!agreed) {
              setState(() => error = s.t('consent.mustAgree'));
              s.announce(s.t('consent.mustAgree'), critical: true);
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
        const VoicePromptCard(),
        HearInstructionsButton(text: s.t('obstacle.instructions')),
        Group(
          children: [
            Text(s.t('obstacle.intro'), style: body),
            Text(s.t('obstacle.limits'), style: body?.copyWith(fontWeight: FontWeight.w600)),
            Text(s.t('obstacle.howToHold'), style: body),
          ],
        ),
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

/// Pairing without typing: the phone asks the laptop, SPEAKS a 3-digit number, and the helper approves the phone
/// showing that number on the dashboard. The 6-digit code form stays available as a fallback (TalkBack users,
/// a laptop address that was not built in).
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
  bool useCode = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final s = AppScope.of(context);
    if (server.text.isEmpty) server.text = s.server;
    if (name.text.isEmpty) name.text = s.t('pair.nameDefault');
  }

  @override
  void dispose() {
    server.dispose();
    code.dispose();
    name.dispose();
    super.dispose();
  }

  Widget _approval(AppState s) {
    final tt = Theme.of(context).textTheme;
    final p = Palette.of(context);
    final r = s.pairRequest;
    final problem = switch (s.pairStatus) {
      'noServer' => s.t('pairReq.noServer'),
      'unreachable' => s.t('pairReq.unreachable'),
      'tls' => s.t('pair.err.tls'),
      'busy' => s.t('pair.err.rate'),
      'denied' => s.t('pairReq.denied'),
      _ => null,
    };
    return Group(
      children: [
        Text(s.t('pairReq.body'), style: tt.titleMedium),
        if (r != null)
          Semantics(
            label: s.t('pairReq.numberLabel', {'digits': AppState.spacedDigits(r.number)}),
            excludeSemantics: true,
            child: Text(
              r.number,
              textAlign: TextAlign.center,
              style: tt.displayLarge?.copyWith(fontWeight: FontWeight.w700, letterSpacing: 12, color: p.text),
            ),
          )
        else if (problem == null)
          const Center(child: CircularProgressIndicator()),
        if (problem != null)
          Semantics(
            liveRegion: true,
            child: Text(problem, style: tt.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = AppScope.of(context);
    return ScreenScaffold(
      title: useCode ? s.t('pair.title') : s.t('pairReq.title'),
      children: [
        if (!useCode) ...[
          _approval(s),
          if (s.pairStatus == 'denied')
            BigButton(
              primary: true,
              label: s.t('common.continue'),
              onPressed: () {
                s.pairStatus = 'idle';
                s.startPairRequest();
              },
            ),
          BigButton(icon: Icons.pin, label: s.t('pairReq.useCode'), onPressed: () => setState(() => useCode = true)),
        ] else ...[
          Text(s.t('pair.intro'), style: Theme.of(context).textTheme.titleMedium),
          TextField(
            controller: server,
            keyboardType: TextInputType.url,
            autocorrect: false,
            decoration: InputDecoration(labelText: s.t('pair.server'), helperText: s.t('pair.serverHint')),
          ),
          TextField(
            controller: code,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
            style: Theme.of(context).textTheme.headlineSmall,
            decoration: InputDecoration(labelText: s.t('pair.code'), helperText: s.t('pair.codeHint')),
          ),
          TextField(
            controller: name,
            decoration: InputDecoration(labelText: s.t('pair.name')),
          ),
          if (error != null)
            Semantics(
              liveRegion: true,
              child: Text(
                error!,
                style: Theme.of(context).textTheme.titleMedium
                    ?.copyWith(color: Theme.of(context).colorScheme.error, fontWeight: FontWeight.w600),
              ),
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
                    if (err != null) s.announce(err, critical: true);
                  },
          ),
          BigButton(label: s.t('pairReq.useApproval'), onPressed: () => setState(() => useCode = false)),
        ],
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
              style: _destructiveText(ctx),
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(yes, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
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
                const SizedBox(height: Space.md),
                Expanded(
                  child: showCallPanel ? _CallPanel(state: s, l: l) : _VoiceButton(state: s, l: l),
                ),
                const SizedBox(height: Space.md),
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
                    const SizedBox(width: Space.md),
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
                const SizedBox(height: Space.md),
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
    return _SystemBars(
      child: Scaffold(
        // fills the screen on normal phones; scrolls instead of overflowing on very small ones / large fonts
        body: SafeArea(
          child: LayoutBuilder(
            builder: (context, box) => SingleChildScrollView(
              child: ConstrainedBox(
                constraints: BoxConstraints(minHeight: box.maxHeight),
                child: IntrinsicHeight(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.lg),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Row(
                          children: [
                            Expanded(child: LargeTitle(s.t('app.title'))),
                            IconButton(
                              tooltip: s.t('settings.title'),
                              iconSize: 32,
                              constraints: const BoxConstraints(minWidth: 56, minHeight: 56),
                              style: IconButton.styleFrom(
                                backgroundColor: Palette.of(context).surface2,
                                foregroundColor: Palette.of(context).text,
                                side: Palette.of(context).highContrast
                                    ? BorderSide(color: Palette.of(context).text, width: 3)
                                    : BorderSide.none,
                              ),
                              icon: const Icon(Icons.settings),
                              onPressed: () =>
                                  Navigator.of(context)
                                      .push(MaterialPageRoute<void>(builder: (_) => const SettingsScreen())),
                            ),
                          ],
                        ),
                        const SizedBox(height: Space.md),
                        Expanded(
                          child: FadeRise(key: ValueKey(on), child: body),
                        ),
                      ],
                    ),
                  ),
                ),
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
    final p = Palette.of(context);
    final tt = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l('home.off'), style: tt.headlineSmall?.copyWith(fontWeight: FontWeight.w600)),
        const SizedBox(height: Space.lg),
        Expanded(
          child: _GiantButton(
            color: p.accent,
            onColor: p.onAccent,
            icon: Icons.play_circle_fill,
            label: s.starting ? l('home.starting') : l('home.start'),
            hint: s.t('home.startHint'),
            onTap: s.starting ? null : s.startAssistance,
          ),
        ),
        const SizedBox(height: Space.lg),
        HearInstructionsButton(text: s.t('home.instructions'), label: l('home.howItWorks')),
        const SizedBox(height: Space.md),
        Text(s.t('live.screenOn'), style: tt.bodyLarge?.copyWith(color: p.muted)),
      ],
    );
  }
}

/// The one huge action of the moment (start / pause / listen again / stop talking / cancel).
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
    final p = Palette.of(context);
    final radius = BorderRadius.circular(28);
    return Semantics(
      button: true,
      enabled: onTap != null,
      label: semanticsPrefix == null ? label : '$semanticsPrefix. $label',
      hint: hint,
      excludeSemantics: true,
      child: PressScale(
        enabled: onTap != null,
        child: Material(
          color: onTap == null ? color.withValues(alpha: 0.55) : color,
          shape: RoundedRectangleBorder(
            borderRadius: radius,
            side: p.highContrast ? BorderSide(color: p.text, width: 4) : BorderSide.none,
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: onTap,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 160),
              child: Padding(
                padding: const EdgeInsets.all(Space.xl),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(icon, size: 88, color: onColor),
                    const SizedBox(height: Space.lg),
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
    final p = Palette.of(context);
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
    // the indicator colour only means state: blue = listening, green = in a call, red = problem, grey = waiting
    final indicator = switch (s.voice) {
      VoicePhase.listening || VoicePhase.hearing => p.accentText,
      VoicePhase.speaking => p.text,
      VoicePhase.inCall => p.success,
      VoicePhase.micDenied => p.danger,
      _ when r?.state == RtcState.failed => p.danger,
      _ => p.muted,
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
      child: Padding(
        padding: const EdgeInsets.all(Space.lg),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ExcludeSemantics(
              child: AnimatedContainer(
                duration: Motion.reduced(context) ? Duration.zero : Motion.fast,
                curve: Motion.curve,
                width: 52,
                height: 52,
                decoration: ShapeDecoration(
                  color: p.highContrast ? p.bg : Color.alphaBlend(indicator.withValues(alpha: 0.14), p.surface),
                  shape: StadiumBorder(side: p.highContrast ? BorderSide(color: p.text, width: 2) : BorderSide.none),
                ),
                child: Icon(icon, size: 30, color: p.highContrast ? p.text : indicator),
              ),
            ),
            const SizedBox(width: Space.md),
            Expanded(
              child: MergeSemantics(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: tt.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
                    if (sub != null) ...[
                      const SizedBox(height: 2),
                      Text(sub, maxLines: 3, overflow: TextOverflow.ellipsis, style: tt.titleMedium),
                    ],
                    const SizedBox(height: Space.xs),
                    Text(details.join(' · '), style: tt.bodyMedium?.copyWith(color: p.muted)),
                  ],
                ),
              ),
            ),
            if (preview != null) ...[
              const SizedBox(width: Space.md),
              ExcludeSemantics(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(Space.md),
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
    final p = Palette.of(context);
    final (label, hint, icon, bg, fg) = switch (s.voice) {
      // speaking: an inverted (dark on light / light on dark) button, clearly different from "listening"
      VoicePhase.speaking => (
        l('voice.btn.stopTalking'),
        s.t('voice.btn.hint.stopTalking'),
        Icons.stop_circle,
        p.text,
        p.bg,
      ),
      VoicePhase.thinking => (l('voice.btn.cancel'), s.t('voice.btn.hint.cancel'), Icons.close, p.surface2, p.text),
      VoicePhase.listening || VoicePhase.hearing => (
        l('voice.btn.pause'),
        s.t('voice.btn.hint.pause'),
        s.voice == VoicePhase.hearing ? Icons.graphic_eq : Icons.mic,
        p.accent,
        p.onAccent,
      ),
      VoicePhase.paused || VoicePhase.micDenied => (
        l('voice.btn.resume'),
        s.t('voice.btn.hint.resume'),
        Icons.mic_none,
        p.accent,
        p.onAccent,
      ),
      VoicePhase.off ||
      VoicePhase.inCall => (l('voice.btn.resume'), s.t('voice.btn.hint.resume'), Icons.mic_none, p.surface2, p.text),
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
    return PhaseSwitcher(
      child: KeyedSubtree(
        key: ValueKey(s.voice),
        child: _GiantButton(
          color: bg,
          onColor: fg,
          icon: icon,
          label: label,
          hint: hint,
          semanticsPrefix: title,
          onTap: s.voice == VoicePhase.off || s.voice == VoicePhase.inCall ? null : s.mainAction,
        ),
      ),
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
    final p = Palette.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.md),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: Space.lg, vertical: Space.md),
          child: MergeSemantics(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  a.abstained
                      ? '${state.t('live.lastAnswer')} (${state.t('answer.uncertain')})'
                      : state.t('live.lastAnswer'),
                  style: tt.titleSmall?.copyWith(color: a.abstained ? p.text : p.muted),
                ),
                const SizedBox(height: 2),
                Text(a.text, maxLines: 3, overflow: TextOverflow.ellipsis, style: tt.titleLarge),
                if (state.answerVoiceMissing)
                  Text(state.t('answer.noVoice'), style: tt.bodyMedium?.copyWith(color: p.muted)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ObstacleBanner extends StatelessWidget {
  const _ObstacleBanner({required this.text});
  final String text;
  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.md),
      // announced (assertive) and spoken by AppState already; here only for low vision
      child: ExcludeSemantics(
        child: Container(
          padding: const EdgeInsets.all(Space.lg),
          decoration: BoxDecoration(
            color: p.warningBg,
            borderRadius: BorderRadius.circular(Radii.card),
            border: p.highContrast ? Border.all(color: p.onWarningBg, width: 3) : null,
          ),
          child: Row(
            children: [
              Icon(Icons.warning_amber_rounded, size: 40, color: p.onWarningBg),
              const SizedBox(width: Space.md),
              Expanded(
                child: Text(
                  text,
                  style: Theme.of(context).textTheme.titleLarge
                      ?.copyWith(color: p.onWarningBg, fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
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
    final p = Palette.of(context);
    final ringingOut = c.phase == CallPhase.ringing && c.initiator == 'phone';
    return Semantics(
      container: true,
      label: ringingOut ? state.t('call.calling') : state.t('call.activeWith', {'who': c.operatorName}),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(Space.lg),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ExcludeSemantics(
                child: Row(
                  children: [
                    Icon(ringingOut ? Icons.ring_volume : Icons.call, size: 32, color: p.success),
                    const SizedBox(width: Space.md),
                    Expanded(
                      child: Text(
                        ringingOut ? state.t('call.calling') : state.t('call.activeWith', {'who': c.operatorName}),
                        style: tt.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: Space.lg),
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
                const SizedBox(height: Space.md),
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
    final p = Palette.of(context);
    const label = TextStyle(fontSize: 22, fontWeight: FontWeight.w600);
    final side = p.highContrast ? BorderSide(color: p.text, width: 3) : BorderSide.none;
    return AlertDialog(
      semanticLabel: '${widget.title}. ${s.t('call.incomingBody')}',
      icon: ExcludeSemantics(child: Icon(Icons.ring_volume, size: 48, color: p.success)),
      title: Text(widget.title),
      content: Text(s.t('call.incomingBody'), style: Theme.of(context).textTheme.titleMedium),
      actionsAlignment: MainAxisAlignment.spaceBetween,
      actionsPadding: const EdgeInsets.fromLTRB(Space.xl, 0, Space.xl, Space.xl),
      actions: [
        SizedBox(
          height: kTarget,
          child: OutlinedButton(
            style: OutlinedButton.styleFrom(
              backgroundColor: p.dangerTint,
              foregroundColor: p.danger,
              side: side,
              minimumSize: const Size(112, kTarget),
            ),
            onPressed: s.declineCall,
            child: Text(s.t('call.decline'), style: label),
          ),
        ),
        SizedBox(
          height: kTarget,
          child: FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: p.success,
              foregroundColor: p.onSuccess,
              side: side,
              minimumSize: const Size(112, kTarget),
            ),
            onPressed: s.acceptCall,
            child: Text(s.t('call.accept'), style: label),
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
    final p = Palette.of(context);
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
              TextButton(style: _destructiveText(ctx), onPressed: () => Navigator.pop(ctx, true), child: Text(yes)),
            ],
          ),
        ) ??
        false;
    Widget section(String text) => Padding(
      padding: const EdgeInsets.only(top: Space.sm),
      child: Semantics(header: true, child: Text(text, style: tt.titleLarge)),
    );
    const divider = Divider(indent: Space.lg, endIndent: Space.lg);
    return ScreenScaffold(
      title: s.t('settings.title'),
      children: [
        HearInstructionsButton(text: s.t('voice.help'), label: s.t('home.howItWorks')),
        section(s.t('settings.language')),
        BigButton(
          label: 'English',
          selected: s.lang == Lang.en,
          primary: s.lang == Lang.en,
          onPressed: () => s.chooseLanguage(Lang.en).then((_) => s.announce(s.t('lang.switched'))),
        ),
        BigButton(
          label: 'Français',
          selected: s.lang == Lang.fr,
          primary: s.lang == Lang.fr,
          onPressed: () => s.chooseLanguage(Lang.fr).then((_) => s.announce(s.t('lang.switched'))),
        ),
        // one grouped list of switches, iOS-settings style
        Group(
          padding: const EdgeInsets.symmetric(vertical: Space.xs),
          spacing: 0,
          children: [
            SwitchListTile(
              value: s.obstacleCues,
              onChanged: (v) =>
                  s.setObstacleCues(v).then((_) => s.announce(s.t(v ? 'obstacle.turnedOn' : 'obstacle.turnedOff'))),
              title: Text(s.t('settings.obstacle'), style: tt.titleMedium?.copyWith(fontWeight: FontWeight.w500)),
              subtitle: Text(s.t('settings.obstacleHint')),
            ),
            divider,
            SwitchListTile(
              value: s.locationSharing,
              onChanged: (v) async {
                final ok = await s.setLocationSharing(v);
                if (!ok && v) {
                  s.announce(s.t('sense.locationUnavailable'), critical: true);
                } else {
                  s.announce(s.t(v ? 'sense.locationOn' : 'sense.locationOff'));
                }
              },
              title: Text(s.t('settings.location'), style: tt.titleMedium?.copyWith(fontWeight: FontWeight.w500)),
              subtitle: Text(s.t('settings.locationHint')),
            ),
            if (s.capabilities != null)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                child: Text(
                  s.t('settings.sensors', {
                    'gps': s.capabilities!.gps ? s.t('common.on') : s.t('common.off'),
                    'compass': s.capabilities!.compass ? s.t('common.yes') : s.t('common.no'),
                    'baro': s.capabilities!.barometer ? s.t('common.yes') : s.t('common.no'),
                    'gyro': s.capabilities!.gyro ? s.t('common.yes') : s.t('common.no'),
                    'tof': s.capabilities!.tof ? s.t('settings.tofFound') : s.t('common.no'),
                  }),
                  style: tt.bodyMedium?.copyWith(color: p.muted),
                ),
              ),
            divider,
            SwitchListTile(
              value: s.speakAnswers,
              onChanged: (v) => s
                  .setSpeakAnswers(v)
                  .then((_) => s.announce(s.t(v ? 'settings.speakAnswersOn' : 'settings.speakAnswersOff'))),
              title: Text(s.t('settings.speakAnswers'), style: tt.titleMedium?.copyWith(fontWeight: FontWeight.w500)),
              subtitle: Text(s.t('settings.speakAnswersHint')),
            ),
            divider,
            SwitchListTile(
              value: s.speakStatus,
              // turning it off is confirmed by the screen reader only (that is what the setting means)
              onChanged: (v) => s.setSpeakStatus(v).then((_) {
                if (v) s.announce(s.t('settings.speakStatusOn'));
              }),
              title: Text(s.t('settings.speakStatus'), style: tt.titleMedium?.copyWith(fontWeight: FontWeight.w500)),
              subtitle: Text(s.t('settings.speakStatusHint')),
            ),
          ],
        ),
        Group(
          padding: const EdgeInsets.fromLTRB(Space.lg, Space.lg, Space.lg, Space.sm),
          children: [
            MergeSemantics(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(s.t('settings.speechRate'), style: tt.titleMedium?.copyWith(fontWeight: FontWeight.w500)),
                  Slider(
                    value: s.speechRate,
                    min: AppState.minRate,
                    max: AppState.maxRate,
                    divisions: 5,
                    onChanged: s.setSpeechRate,
                    onChangeEnd: (_) => s.announce(s.t('rate.changed')), // heard at the new speed
                  ),
                ],
              ),
            ),
          ],
        ),
        Group(
          children: [
            Text(s.t('privacy.noFaces'), style: tt.bodyLarge),
            Text(s.t('privacy.noAudio'), style: tt.bodyLarge),
            if (s.server.isNotEmpty)
              Text('${s.t('pair.server')}: ${s.server}', style: tt.bodyMedium?.copyWith(color: p.muted)),
          ],
        ),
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
