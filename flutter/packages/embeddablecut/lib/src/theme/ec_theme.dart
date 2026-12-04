// SPDX-License-Identifier: MIT
//
// The editor's theme: the web's dark default, its light theme, or the
// system's choice, with any THEME_TOKENS overridden as the web's `setTheme`
// takes them. It rides on ThemeData as an extension, so widgets read it with
// `context.ec`, and the host's choice lives in signals (EcThemeController).

import 'package:flutter/cupertino.dart' show CupertinoPageTransitionsBuilder;
import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../layout/window.dart';
import 'css_color.dart';
import 'lucide.g.dart';
import 'tokens.g.dart';
import 'type.dart';

enum EcThemeMode { dark, light, system }

/// Tailwind's `black`: dialog overlays and shadows, the same in both themes.
const ecBlack = Color(0xFF000000);

@immutable
final class EcTheme extends ThemeExtension<EcTheme> {
  const EcTheme({
    required this.colors,
    this.radii = const EcRadii(),
    this.brightness = Brightness.dark,
    this.density,
  });

  static const dark = EcTheme(colors: EcColors.dark);
  static const light = EcTheme(
    colors: EcColors.light,
    brightness: Brightness.light,
  );

  /// The theme for [mode], with [tokens] over it as the web's `setTheme`
  /// takes them: by `THEME_TOKENS` name, each a [Color] or a CSS color string,
  /// and `radius` a CSS length or a number of pixels. Unknown names are
  /// ignored, as on the web; a value that can't be read is a
  /// [FormatException].
  factory EcTheme.resolve({
    EcThemeMode mode = EcThemeMode.dark,
    Brightness platformBrightness = Brightness.dark,
    Map<String, Object?> tokens = const {},
    EcDensity? density,
  }) {
    final light = switch (mode) {
      EcThemeMode.dark => false,
      EcThemeMode.light => true,
      EcThemeMode.system => platformBrightness == Brightness.light,
    };
    var colors = light ? EcColors.light : EcColors.dark;
    var radius = EcRadii.base;
    for (final MapEntry(:key, :value) in tokens.entries) {
      if (value == null || value == '' || !ecThemeTokens.contains(key)) {
        continue;
      }
      if (key == 'radius') {
        radius = _cssLength(value);
      } else {
        colors = colors.withToken(
          key,
          value is Color ? value : parseCssColor('$value'),
        );
      }
    }
    return EcTheme(
      colors: colors,
      radii: EcRadii(radius),
      brightness: light ? Brightness.light : Brightness.dark,
      density: density,
    );
  }

  final EcColors colors;
  final EcRadii radii;
  final Brightness brightness;

  /// The host's choice of input density; null decides from the platform.
  final EcDensity? density;

  @override
  EcTheme copyWith({
    EcColors? colors,
    EcRadii? radii,
    Brightness? brightness,
    EcDensity? density,
  }) => EcTheme(
    colors: colors ?? this.colors,
    radii: radii ?? this.radii,
    brightness: brightness ?? this.brightness,
    density: density ?? this.density,
  );

  @override
  EcTheme lerp(EcTheme? other, double t) {
    if (other == null) return this;
    return EcTheme(
      colors: EcColors.lerp(colors, other.colors, t),
      radii: EcRadii(radii.radius + (other.radii.radius - radii.radius) * t),
      brightness: t < 0.5 ? brightness : other.brightness,
      density: t < 0.5 ? density : other.density,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is EcTheme &&
      other.colors == colors &&
      other.radii.radius == radii.radius &&
      other.brightness == brightness &&
      other.density == density;

  @override
  int get hashCode => Object.hash(colors, radii.radius, brightness, density);
}

double _cssLength(Object value) {
  if (value is num) return value.toDouble();
  final text = '$value'.trim();
  final match = RegExp(r'^(-?[\d.]+)(px|rem)?$').firstMatch(text);
  final number = match == null ? null : double.tryParse(match.group(1)!);
  if (number == null) {
    throw FormatException('Not a CSS length this editor understands', text);
  }
  return match!.group(2) == 'rem' ? number * 16 : number;
}

extension EcThemeContext on BuildContext {
  /// The editor's theme, or the dark default outside one.
  EcTheme get ec => Theme.of(this).extension<EcTheme>() ?? EcTheme.dark;
}

/// The host's theme choice, as signals: what the web's `ThemeController`
/// holds, with its `setTheme` semantics.
final class EcThemeController {
  EcThemeController({
    EcThemeMode mode = EcThemeMode.dark,
    Map<String, Object?> tokens = const {},
    EcDensity? density,
  }) : mode = signal(mode),
       tokens = signal(tokens),
       density = signal(density);

  final Signal<EcThemeMode> mode;
  final Signal<Map<String, Object?>> tokens;

  /// Null decides from the platform.
  final Signal<EcDensity?> density;

  /// The web's `setTheme`, for a host that forwards its JSON: a mode name
  /// keeps the tokens; `{mode, tokens}` replaces both; any other map is
  /// tokens, keeping the mode.
  void setTheme(Object theme) => batch(() {
    switch (theme) {
      case String name:
        mode.value = _mode(name);
      case Map<String, Object?> map
          when map.containsKey('mode') || map.containsKey('tokens'):
        final name = map['mode'];
        mode.value = name is String ? _mode(name) : EcThemeMode.dark;
        tokens.value = {...?(map['tokens'] as Map?)?.cast<String, Object?>()};
      case Map<String, Object?> map:
        tokens.value = {...map};
      default:
        throw ArgumentError.value(theme, 'theme', 'A mode name or a map');
    }
  });

  static EcThemeMode _mode(String name) => EcThemeMode.values.firstWhere(
    (m) => m.name == name,
    orElse: () => throw ArgumentError.value(name, 'mode'),
  );

  /// The theme in effect for a platform brightness: `system` resolved.
  EcTheme resolve(Brightness platformBrightness) => EcTheme.resolve(
    mode: mode.value,
    platformBrightness: platformBrightness,
    tokens: tokens.value,
    density: density.value,
  );
}

/// Themes [child] from [controller], following the platform's brightness
/// when the mode is `system`.
class EcThemed extends StatelessWidget {
  const EcThemed({super.key, required this.controller, required this.child});

  final EcThemeController controller;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final brightness = MediaQuery.platformBrightnessOf(context);
    final platform = Theme.of(context).platform;
    return SignalBuilder(
      builder: (context) {
        final data = buildEditorTheme(
          controller.resolve(brightness),
          platform: platform,
        );
        return Theme(
          data: data,
          child: DefaultTextStyle(
            style: EcType.base.copyWith(color: data.colorScheme.onSurface),
            child: child,
          ),
        );
      },
    );
  }
}

/// Material's ThemeData from the editor's tokens, so what Material draws
/// itself (selection, scrollbars, route transitions, the back arrow) matches
/// the kit. [EcTheme] rides along as an extension.
ThemeData buildEditorTheme(EcTheme theme, {TargetPlatform? platform}) {
  final c = theme.colors;
  final target = platform ?? defaultTargetPlatform;
  final density = theme.density ?? EcDensity.forPlatform(target);
  final scheme = ColorScheme(
    brightness: theme.brightness,
    primary: c.primary,
    onPrimary: c.primaryForeground,
    primaryContainer: c.primary,
    onPrimaryContainer: c.primaryForeground,
    secondary: c.secondary,
    onSecondary: c.secondaryForeground,
    secondaryContainer: c.accent,
    onSecondaryContainer: c.accentForeground,
    tertiary: c.ring,
    onTertiary: c.primaryForeground,
    error: c.destructive,
    onError: c.destructiveForeground,
    surface: c.background,
    onSurface: c.foreground,
    onSurfaceVariant: c.mutedForeground,
    surfaceContainerLowest: c.timelineBg,
    surfaceContainerLow: c.panelHeader,
    surfaceContainer: c.card,
    surfaceContainerHigh: c.popover,
    surfaceContainerHighest: c.muted,
    surfaceTint: const Color(0x00000000),
    outline: c.input,
    outlineVariant: c.border,
    shadow: ecBlack,
    scrim: ecBlack,
    inverseSurface: c.foreground,
    onInverseSurface: c.background,
    inversePrimary: c.primary,
  );
  TextStyle ink(TextStyle style) => style.copyWith(color: c.foreground);
  final touch = density == EcDensity.touch;
  return ThemeData(
    useMaterial3: true,
    brightness: theme.brightness,
    platform: target,
    colorScheme: scheme,
    scaffoldBackgroundColor: c.background,
    canvasColor: c.background,
    cardColor: c.card,
    dividerColor: c.border,
    fontFamily: EcFonts.sansInPackage,
    materialTapTargetSize: touch
        ? MaterialTapTargetSize.padded
        : MaterialTapTargetSize.shrinkWrap,
    // A ripple is Android's touch response. The web has none, and iOS and
    // desktop answer a press with a highlight, which the kit's sink gives.
    splashFactory: switch (target) {
      TargetPlatform.android ||
      TargetPlatform.fuchsia => InkSparkle.splashFactory,
      _ => NoSplash.splashFactory,
    },
    splashColor: c.foreground.withValues(alpha: 0.12),
    highlightColor: const Color(0x00000000),
    hoverColor: c.accent,
    // The web draws no focus ring: app.css's `*:focus-visible` removes them.
    focusColor: const Color(0x00000000),
    textTheme: TextTheme(
      headlineSmall: ink(EcType.headline),
      titleLarge: ink(EcType.lg.copyWith(fontWeight: FontWeight.w600)),
      titleMedium: ink(EcType.title),
      titleSmall: ink(EcType.sm.copyWith(fontWeight: FontWeight.w500)),
      bodyLarge: ink(EcType.base),
      bodyMedium: ink(EcType.body),
      bodySmall: ink(EcType.xs),
      labelLarge: ink(ecText(14, weight: 500, height: 20 / 14)),
      labelMedium: ink(EcType.label),
      labelSmall: ink(EcType.micro),
    ),
    iconTheme: IconThemeData(size: 16, color: c.foreground),
    actionIconTheme: ActionIconThemeData(
      backButtonIconBuilder: (_) => const Icon(LucideIcons.arrowLeft),
      closeButtonIconBuilder: (_) => const Icon(LucideIcons.x),
      drawerButtonIconBuilder: (_) => const Icon(LucideIcons.menu),
      endDrawerButtonIconBuilder: (_) => const Icon(LucideIcons.menu),
    ),
    dividerTheme: DividerThemeData(color: c.border, thickness: 1, space: 1),
    textSelectionTheme: TextSelectionThemeData(
      cursorColor: c.foreground,
      selectionColor: c.primary.withValues(alpha: 0.3),
      selectionHandleColor: c.primary,
    ),
    // Desktop: the page's ::-webkit-scrollbar, 12px with a 2px track-colored
    // border around the thumb. Touch: the platform's thin overlay thumb, as
    // mobile browsers ignore those rules.
    scrollbarTheme: touch
        ? ScrollbarThemeData(
            thumbColor: WidgetStatePropertyAll(c.scrollbarThumb),
            radius: const Radius.circular(2),
            thickness: const WidgetStatePropertyAll(4),
          )
        : ScrollbarThemeData(
            thumbVisibility: const WidgetStatePropertyAll(true),
            trackVisibility: const WidgetStatePropertyAll(true),
            thickness: const WidgetStatePropertyAll(8),
            radius: const Radius.circular(4),
            crossAxisMargin: 2,
            mainAxisMargin: 2,
            thumbColor: WidgetStateProperty.resolveWith(
              (states) =>
                  states.contains(WidgetState.hovered) ||
                      states.contains(WidgetState.dragged)
                  ? c.scrollbarThumbHover
                  : c.scrollbarThumb,
            ),
            trackColor: WidgetStatePropertyAll(c.scrollbarTrack),
            trackBorderColor: WidgetStatePropertyAll(c.scrollbarTrack),
          ),
    tooltipTheme: TooltipThemeData(
      decoration: BoxDecoration(
        color: c.primary,
        borderRadius: BorderRadius.circular(theme.radii.md),
      ),
      textStyle: EcType.xs.copyWith(color: c.primaryForeground),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      waitDuration: const Duration(milliseconds: 300),
      preferBelow: false,
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(
      color: c.primary,
      linearTrackColor: c.secondary,
      circularTrackColor: const Color(0x00000000),
    ),
    pageTransitionsTheme: const PageTransitionsTheme(
      builders: {
        TargetPlatform.android: PredictiveBackPageTransitionsBuilder(),
        TargetPlatform.iOS: CupertinoPageTransitionsBuilder(),
        TargetPlatform.macOS: FadeForwardsPageTransitionsBuilder(),
        TargetPlatform.windows: FadeForwardsPageTransitionsBuilder(),
        TargetPlatform.linux: FadeForwardsPageTransitionsBuilder(),
        TargetPlatform.fuchsia: FadeForwardsPageTransitionsBuilder(),
      },
    ),
    extensions: [theme],
  );
}
