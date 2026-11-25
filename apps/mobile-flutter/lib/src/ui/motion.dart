import 'package:flutter/cupertino.dart';

/// One motion language for the whole app (docs/ux/APPLE_REDESIGN.md): a single ease-out curve, 200 ms for
/// colour / opacity / press feedback, 500 ms for entrances. Only transform and opacity animate, and everything
/// is skipped when the OS asks for reduced motion.
abstract final class Motion {
  static const Curve curve = Cubic(0.22, 1, 0.36, 1);
  static const Duration fast = Duration(milliseconds: 200);
  static const Duration medium = Duration(milliseconds: 300);
  static const Duration slow = Duration(milliseconds: 500);

  /// True when the user turned animations off (Android "Remove animations", iOS "Reduce motion").
  static bool reduced(BuildContext context) => MediaQuery.maybeDisableAnimationsOf(context) ?? false;
}

/// Scales its child to 0.98 while a finger is down (visual press feedback only: it never consumes the tap,
/// so the button underneath and the "tap anywhere" area keep working exactly as before).
class PressScale extends StatefulWidget {
  const PressScale({super.key, required this.child, this.enabled = true});
  final Widget child;
  final bool enabled;
  @override
  State<PressScale> createState() => _PressScaleState();
}

class _PressScaleState extends State<PressScale> {
  bool _down = false;

  void _set(bool v) {
    if (_down != v && mounted) setState(() => _down = v);
  }

  @override
  Widget build(BuildContext context) {
    if (Motion.reduced(context)) return widget.child;
    return Listener(
      behavior: HitTestBehavior.deferToChild,
      onPointerDown: widget.enabled ? (_) => _set(true) : null,
      onPointerUp: (_) => _set(false),
      onPointerCancel: (_) => _set(false),
      child: AnimatedScale(
        scale: _down && widget.enabled ? 0.98 : 1,
        duration: Motion.fast,
        curve: Motion.curve,
        child: widget.child,
      ),
    );
  }
}

/// Page / content entrance: fade in and rise 8 px over 500 ms, once, when first shown.
class FadeRise extends StatefulWidget {
  const FadeRise({super.key, required this.child});
  final Widget child;
  @override
  State<FadeRise> createState() => _FadeRiseState();
}

class _FadeRiseState extends State<FadeRise> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: Motion.slow);
  late final Animation<double> _t = CurvedAnimation(parent: _c, curve: Motion.curve);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (Motion.reduced(context)) {
      _c.value = 1; // final state at once
    } else if (_c.status == AnimationStatus.dismissed) {
      _c.forward();
    }
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (Motion.reduced(context)) return widget.child;
    return AnimatedBuilder(
      animation: _t,
      child: widget.child,
      builder: (context, child) => Opacity(
        opacity: _t.value,
        // keep the content in the semantics tree from the first frame (screen readers must not wait for it)
        alwaysIncludeSemantics: true,
        child: Transform.translate(offset: Offset(0, 8 * (1 - _t.value)), child: child),
      ),
    );
  }
}

/// Cross-fades (with a barely visible 0.98 scale) between children keyed by state, e.g. the voice phase.
/// Outgoing children are hidden from the screen reader and from taps. Reduced motion: instant swap.
class PhaseSwitcher extends StatelessWidget {
  const PhaseSwitcher({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (Motion.reduced(context)) return child;
    return AnimatedSwitcher(
      duration: Motion.fast,
      switchInCurve: Motion.curve,
      switchOutCurve: Motion.curve,
      transitionBuilder: (child, animation) => FadeTransition(
        opacity: animation,
        child: ScaleTransition(scale: Tween<double>(begin: 0.98, end: 1).animate(animation), child: child),
      ),
      layoutBuilder: (current, previous) => Stack(
        fit: StackFit.passthrough,
        children: [
          for (final p in previous) IgnorePointer(child: ExcludeSemantics(child: p)),
          ?current,
        ],
      ),
      child: child,
    );
  }
}

/// Cupertino-style horizontal slide on every platform; no movement at all under reduced motion.
class CalmPageTransitionsBuilder extends CupertinoPageTransitionsBuilder {
  const CalmPageTransitionsBuilder();

  @override
  DelegatedTransitionBuilder? get delegatedTransition => _delegated;

  static Widget? _delegated(
    BuildContext context,
    Animation<double> animation,
    Animation<double> secondaryAnimation,
    bool allowSnapshotting,
    Widget? child,
  ) {
    if (Motion.reduced(context)) return child;
    return CupertinoPageTransition.delegatedTransition(
      context,
      animation,
      secondaryAnimation,
      allowSnapshotting,
      child,
    );
  }

  @override
  Widget buildTransitions<T>(
    PageRoute<T> route,
    BuildContext context,
    Animation<double> animation,
    Animation<double> secondaryAnimation,
    Widget child,
  ) {
    if (Motion.reduced(context)) return child;
    return super.buildTransitions(route, context, animation, secondaryAnimation, child);
  }
}
