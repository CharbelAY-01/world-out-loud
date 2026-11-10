import 'package:flutter/material.dart';

/// Colours from packages/ui/src/tokens.css (contrast ratios checked there): navy + signal amber.
ThemeData buildTheme(Brightness b, {bool highContrast = false}) {
  final dark = b == Brightness.dark;
  final scheme = ColorScheme(
    brightness: b,
    primary: dark ? const Color(0xFFF2B33D) : const Color(0xFF12325C),
    onPrimary: dark ? const Color(0xFF0E1A2B) : Colors.white,
    secondary: const Color(0xFFF2B33D),
    onSecondary: const Color(0xFF0E1A2B),
    secondaryContainer: dark ? const Color(0xFF172942) : const Color(0xFFE8EEF7),
    onSecondaryContainer: dark ? const Color(0xFFE8EDF4) : const Color(0xFF0E1A2B),
    error: dark ? const Color(0xFFFF8A80) : const Color(0xFFB42318),
    onError: dark ? const Color(0xFF0E1A2B) : Colors.white,
    surface: highContrast ? (dark ? Colors.black : Colors.white) : (dark ? const Color(0xFF111F33) : Colors.white),
    onSurface: highContrast
        ? (dark ? Colors.white : Colors.black)
        : (dark ? const Color(0xFFE8EDF4) : const Color(0xFF0E1A2B)),
    outline: highContrast
        ? (dark ? Colors.white : Colors.black)
        : (dark ? const Color(0xFF5B6B82) : const Color(0xFF76839A)),
  );
  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: highContrast ? scheme.surface : (dark ? const Color(0xFF0A1422) : const Color(0xFFF6F7F9)),
    visualDensity: VisualDensity.standard,
    materialTapTargetSize: MaterialTapTargetSize.padded,
    textTheme: Typography.material2021(platform: TargetPlatform.android).englishLike
        .apply(bodyColor: scheme.onSurface, displayColor: scheme.onSurface),
    appBarTheme: AppBarTheme(
      backgroundColor: dark ? const Color(0xFF0A1422) : const Color(0xFF12325C),
      foregroundColor: dark ? const Color(0xFFE8EDF4) : Colors.white,
      titleTextStyle: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600),
    ),
  );
}
