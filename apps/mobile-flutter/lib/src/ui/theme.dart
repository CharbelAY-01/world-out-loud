import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'motion.dart';

/// Calm, Apple-like palette from docs/ux/APPLE_REDESIGN.md (contrast measured there). Neutral greys, one blue
/// accent; colour only means state. The OS high-contrast setting switches to black / white / yellow with thick
/// outlines and no tints.
@immutable
class Palette extends ThemeExtension<Palette> {
  const Palette({
    required this.highContrast,
    required this.bg,
    required this.surface,
    required this.surface2,
    required this.text,
    required this.muted,
    required this.border,
    required this.accent,
    required this.onAccent,
    required this.accentText,
    required this.tint,
    required this.danger,
    required this.onDanger,
    required this.dangerTint,
    required this.success,
    required this.onSuccess,
    required this.warningBg,
    required this.onWarningBg,
  });

  final bool highContrast;
  final Color bg, surface, surface2, text, muted, border;

  /// Primary fill and the text drawn on it.
  final Color accent, onAccent;

  /// Accent used as text (links, tinted buttons) and the 12 % accent tint behind secondary buttons.
  final Color accentText, tint;
  final Color danger, onDanger, dangerTint;
  final Color success, onSuccess;

  /// Strong attention fill (obstacle banner) and its text.
  final Color warningBg, onWarningBg;

  /// Outline width for controls in high contrast (0 otherwise: tints instead of borders).
  double get outlineWidth => highContrast ? 3 : 0;

  static Palette of(BuildContext context) => Theme.of(context).extension<Palette>()!;

  static Palette build(Brightness b, {bool highContrast = false}) {
    final dark = b == Brightness.dark;
    if (highContrast) {
      const yellow = Color(0xFFFFD400);
      final fg = dark ? Colors.white : Colors.black;
      final bg = dark ? Colors.black : Colors.white;
      return Palette(
        highContrast: true,
        bg: bg,
        surface: bg,
        surface2: bg,
        text: fg,
        muted: fg,
        border: fg,
        accent: dark ? yellow : Colors.black,
        onAccent: dark ? Colors.black : yellow,
        accentText: fg,
        tint: bg,
        danger: dark ? const Color(0xFFFF8A80) : const Color(0xFFA3000F),
        onDanger: dark ? Colors.black : Colors.white,
        dangerTint: bg,
        success: dark ? const Color(0xFF30D158) : const Color(0xFF0B5C22),
        onSuccess: dark ? Colors.black : Colors.white,
        warningBg: yellow,
        onWarningBg: Colors.black,
      );
    }
    const accent = Color(0xFF0071E3);
    final danger = dark ? const Color(0xFFFF6961) : const Color(0xFFD70015);
    final bg = dark ? Colors.black : const Color(0xFFF5F5F7);
    return Palette(
      highContrast: false,
      bg: bg,
      surface: dark ? const Color(0xFF1C1C1E) : Colors.white,
      surface2: dark ? const Color(0xFF2C2C2E) : const Color(0xFFEBEBF0),
      text: dark ? const Color(0xFFF5F5F7) : const Color(0xFF1D1D1F),
      muted: dark ? const Color(0xFFA1A1A6) : const Color(0xFF636366),
      border: dark ? const Color(0xFF38383A) : const Color(0xFFE3E3E8),
      accent: accent,
      onAccent: Colors.white,
      accentText: dark ? const Color(0xFF2997FF) : const Color(0xFF0066CC),
      tint: Color.alphaBlend(accent.withValues(alpha: dark ? 0.22 : 0.12), bg),
      danger: danger,
      onDanger: dark ? Colors.black : Colors.white,
      dangerTint: Color.alphaBlend(danger.withValues(alpha: dark ? 0.18 : 0.10), bg),
      success: dark ? const Color(0xFF30D158) : const Color(0xFF1A7F37),
      onSuccess: dark ? Colors.black : Colors.white,
      warningBg: const Color(0xFFFFD60A),
      onWarningBg: const Color(0xFF1D1D1F),
    );
  }

  @override
  Palette copyWith() => this;

  @override
  Palette lerp(ThemeExtension<Palette>? other, double t) => (other is Palette && t >= 0.5) ? other : this;
}

/// Spacing scale (dp): tight inside groups, generous between them.
abstract final class Space {
  static const double xs = 4, sm = 8, md = 12, lg = 16, xl = 24, xxl = 32;
}

/// Radii: controls 14, cards / sheets 20, chips pill.
abstract final class Radii {
  static const double control = 14, card = 20, pill = 999;
}

ThemeData buildTheme(Brightness b, {bool highContrast = false}) {
  final p = Palette.build(b, highContrast: highContrast);
  final dark = b == Brightness.dark;
  final scheme = ColorScheme(
    brightness: b,
    primary: p.accent,
    onPrimary: p.onAccent,
    secondary: p.accentText,
    onSecondary: p.bg,
    secondaryContainer: p.tint,
    onSecondaryContainer: p.text,
    tertiary: p.success,
    onTertiary: p.onSuccess,
    error: p.danger,
    onError: p.onDanger,
    surface: p.surface,
    onSurface: p.text,
    onSurfaceVariant: p.muted,
    surfaceContainerHighest: p.surface2,
    surfaceContainerHigh: p.surface2,
    surfaceContainer: p.surface,
    surfaceContainerLow: p.surface,
    surfaceContainerLowest: p.surface,
    surfaceTint: Colors.transparent,
    outline: highContrast ? p.text : (dark ? const Color(0xFF7C7C80) : const Color(0xFF86868B)),
    outlineVariant: p.border,
  );

  const heading = -0.4;
  final base = Typography.material2021(platform: TargetPlatform.android).englishLike;
  final textTheme = base
      .copyWith(
        displaySmall: base.displaySmall?.copyWith(
          fontSize: 36,
          height: 40 / 36,
          fontWeight: FontWeight.w700,
          letterSpacing: heading,
        ),
        headlineLarge: base.headlineLarge?.copyWith(
          fontSize: 32,
          height: 38 / 32,
          fontWeight: FontWeight.w700,
          letterSpacing: heading,
        ),
        headlineMedium: base.headlineMedium?.copyWith(
          fontSize: 28,
          height: 34 / 28,
          fontWeight: FontWeight.w700,
          letterSpacing: heading,
        ),
        headlineSmall: base.headlineSmall?.copyWith(
          fontSize: 24,
          height: 32 / 24,
          fontWeight: FontWeight.w600,
          letterSpacing: heading,
        ),
        titleLarge: base.titleLarge?.copyWith(
          fontSize: 20,
          height: 28 / 20,
          fontWeight: FontWeight.w600,
          letterSpacing: -0.2,
        ),
        titleMedium: base.titleMedium?.copyWith(
          fontSize: 18,
          height: 28 / 18,
          fontWeight: FontWeight.w400,
          letterSpacing: 0,
        ),
        titleSmall: base.titleSmall?.copyWith(fontSize: 16, height: 24 / 16, fontWeight: FontWeight.w600),
        bodyLarge: base.bodyLarge?.copyWith(fontSize: 17, height: 24 / 17, letterSpacing: 0),
        bodyMedium: base.bodyMedium?.copyWith(fontSize: 15, height: 20 / 15, letterSpacing: 0),
        bodySmall: base.bodySmall?.copyWith(fontSize: 13, height: 16 / 13, letterSpacing: 0),
        labelLarge: base.labelLarge?.copyWith(fontSize: 17, fontWeight: FontWeight.w600, letterSpacing: 0),
      )
      .apply(bodyColor: p.text, displayColor: p.text);

  final controlShape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(Radii.control));
  final hcSide = highContrast ? BorderSide(color: p.text, width: 3) : BorderSide.none;
  const minSize = Size(64, 56);
  final buttonText = textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600);

  final transitions = PageTransitionsTheme(
    builders: {for (final t in TargetPlatform.values) t: const CalmPageTransitionsBuilder()},
  );

  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    extensions: [p],
    scaffoldBackgroundColor: p.bg,
    canvasColor: p.bg,
    visualDensity: VisualDensity.standard,
    materialTapTargetSize: MaterialTapTargetSize.padded,
    splashFactory: InkRipple.splashFactory,
    textTheme: textTheme,
    pageTransitionsTheme: transitions,
    dividerTheme: DividerThemeData(color: p.border, thickness: highContrast ? 2 : 1, space: 1),
    iconTheme: IconThemeData(color: p.text, size: 28),
    appBarTheme: AppBarTheme(
      backgroundColor: p.bg,
      foregroundColor: p.text,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      iconTheme: IconThemeData(color: p.accentText, size: 30),
      actionsIconTheme: IconThemeData(color: p.text, size: 30),
      titleTextStyle: textTheme.titleLarge,
      systemOverlayStyle: dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
    ),
    cardTheme: CardThemeData(
      color: p.surface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(Radii.card),
        side: highContrast ? BorderSide(color: p.text, width: 2) : BorderSide.none,
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: p.accent,
        foregroundColor: p.onAccent,
        minimumSize: minSize,
        shape: controlShape,
        side: hcSide,
        textStyle: buttonText,
        padding: const EdgeInsets.symmetric(horizontal: Space.xl, vertical: Space.md),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        backgroundColor: p.tint,
        foregroundColor: p.accentText,
        minimumSize: minSize,
        shape: controlShape,
        side: highContrast ? BorderSide(color: p.text, width: 3) : BorderSide.none,
        textStyle: buttonText,
        padding: const EdgeInsets.symmetric(horizontal: Space.xl, vertical: Space.md),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        foregroundColor: p.accentText,
        minimumSize: minSize,
        shape: controlShape,
        textStyle: buttonText,
        padding: const EdgeInsets.symmetric(horizontal: Space.lg, vertical: Space.md),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(foregroundColor: p.text, minimumSize: const Size(56, 56)),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: p.surface,
      contentPadding: const EdgeInsets.symmetric(horizontal: Space.lg, vertical: Space.lg),
      labelStyle: TextStyle(color: p.muted, fontSize: 17),
      floatingLabelStyle: TextStyle(color: p.accentText, fontSize: 17, fontWeight: FontWeight.w600),
      helperStyle: TextStyle(color: p.muted, fontSize: 15),
      helperMaxLines: 3,
      errorMaxLines: 3,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Radii.control),
        borderSide: BorderSide(color: scheme.outline, width: highContrast ? 3 : 1),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Radii.control),
        borderSide: BorderSide(color: scheme.outline, width: highContrast ? 3 : 1),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Radii.control),
        borderSide: BorderSide(color: highContrast ? p.text : p.accent, width: 3),
      ),
    ),
    switchTheme: SwitchThemeData(
      thumbColor: WidgetStateProperty.resolveWith(
        (s) => s.contains(WidgetState.selected) ? (highContrast ? p.onAccent : Colors.white) : p.surface,
      ),
      trackColor: WidgetStateProperty.resolveWith(
        (s) => s.contains(WidgetState.selected) ? (highContrast ? p.accent : p.success) : p.surface2,
      ),
      trackOutlineColor: WidgetStateProperty.resolveWith(
        (s) => s.contains(WidgetState.selected) ? Colors.transparent : scheme.outline,
      ),
      trackOutlineWidth: WidgetStatePropertyAll(highContrast ? 3 : 1.5),
    ),
    checkboxTheme: CheckboxThemeData(
      fillColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? p.accent : null),
      checkColor: WidgetStatePropertyAll(p.onAccent),
      side: BorderSide(color: scheme.outline, width: 2),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
    ),
    sliderTheme: SliderThemeData(
      activeTrackColor: p.accent,
      inactiveTrackColor: p.surface2,
      thumbColor: highContrast ? p.text : p.accent,
    ),
    listTileTheme: ListTileThemeData(
      contentPadding: const EdgeInsets.symmetric(horizontal: Space.lg, vertical: Space.xs),
      minVerticalPadding: Space.md,
      titleTextStyle: textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w500),
      subtitleTextStyle: textTheme.bodyMedium?.copyWith(color: p.muted),
      iconColor: p.text,
      textColor: p.text,
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: p.surface,
      surfaceTintColor: Colors.transparent,
      elevation: highContrast ? 0 : 8,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(Radii.card),
        side: highContrast ? BorderSide(color: p.text, width: 3) : BorderSide.none,
      ),
      titleTextStyle: textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
      contentTextStyle: textTheme.titleMedium,
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: highContrast ? p.text : (dark ? p.surface2 : const Color(0xFF1D1D1F)),
      contentTextStyle: TextStyle(
        color: highContrast ? p.bg : const Color(0xFFF5F5F7),
        fontSize: 17,
        fontWeight: FontWeight.w500,
      ),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Radii.control)),
      elevation: highContrast ? 0 : 4,
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: p.accent),
  );
}
