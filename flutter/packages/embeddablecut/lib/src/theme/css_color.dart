// SPDX-License-Identifier: MIT
//
// CSS colors in Dart, so a host can theme the Flutter editor with the strings
// it gives the web editor's `setTheme`. Conversions are tool/make_tokens.mjs's:
// oklab through D50 to sRGB as Chrome does, clipped per channel, 8 bits.

import 'dart:math' as math;
import 'dart:ui' show Color;

/// [value] as a color: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`,
/// `rgba()`, `hsl()`, `hsla()`, `oklch()`, `oklab()` (modern or legacy
/// syntax) and the basic named colors. Throws a [FormatException] for
/// anything else.
Color parseCssColor(String value) {
  final color = tryParseCssColor(value);
  if (color == null) {
    throw FormatException('Not a CSS color this editor understands', value);
  }
  return color;
}

/// [parseCssColor], or null for what it can't read.
Color? tryParseCssColor(String value) {
  final text = value.trim().toLowerCase();
  if (text.startsWith('#')) return _hex(text.substring(1));
  final named = _named[text];
  if (named != null) return named;
  final call = RegExp(r'^([a-z]+)\((.*)\)$').firstMatch(text);
  if (call == null) return null;
  final args = _channels(call.group(2)!);
  if (args == null) return null;
  final (parts, alpha) = args;
  if (parts.length != 3 || alpha == null) return null;
  switch (call.group(1)) {
    case 'rgb' || 'rgba':
      final rgb = [for (final p in parts) _number(p, percentOf: 255)];
      if (rgb.contains(null)) return null;
      return _srgb(rgb[0]! / 255, rgb[1]! / 255, rgb[2]! / 255, alpha);
    case 'hsl' || 'hsla':
      final h = _hue(parts[0]);
      final s = _number(parts[1]);
      final l = _number(parts[2]);
      if (h == null || s == null || l == null) return null;
      final (r, g, b) = _hslToSrgb(h, s, l);
      return _srgb(r, g, b, alpha);
    case 'oklch':
      final l = _number(parts[0]);
      final c = _number(parts[1], percentOf: 0.4);
      final h = _hue(parts[2]);
      if (l == null || c == null || h == null) return null;
      return oklch(l, c, h, alpha);
    case 'oklab':
      final l = _number(parts[0]);
      final a = _number(parts[1], percentOf: 0.4);
      final b = _number(parts[2], percentOf: 0.4);
      if (l == null || a == null || b == null) return null;
      return _fromOklab((l, a, b), alpha);
  }
  return null;
}

/// `oklch(l c h / alpha)` in sRGB, as a browser paints it.
Color oklch(double l, double c, double h, [double alpha = 1]) {
  final rad = h * math.pi / 180;
  return _fromOklab((l, c * math.cos(rad), c * math.sin(rad)), alpha);
}

/// `color-mix(in oklab, a p, b)`: [p] of [a], the rest [b], premultiplied.
Color cssColorMix(Color a, Color b, double p) {
  final la = _toOklab(a);
  final lb = _toOklab(b);
  final alpha = a.a * p + b.a * (1 - p);
  if (alpha == 0) return const Color(0x00000000);
  double mix(double x, double y) => (x * a.a * p + y * b.a * (1 - p)) / alpha;
  return _fromOklab((
    mix(la.$1, lb.$1),
    mix(la.$2, lb.$2),
    mix(la.$3, lb.$3),
  ), alpha);
}

typedef _Vec = (double, double, double);
typedef _Mat = (_Vec, _Vec, _Vec);

_Vec _mul(_Mat m, _Vec v) {
  double row(_Vec r) => r.$1 * v.$1 + r.$2 * v.$2 + r.$3 * v.$3;
  return (row(m.$1), row(m.$2), row(m.$3));
}

const _Mat _oklabToLms = (
  (1, 0.3963377773761749, 0.2158037573099136),
  (1, -0.1055613458156586, -0.0638541728258133),
  (1, -0.0894841775298119, -1.2914855480194092),
);
const _Mat _lmsToXyz = (
  (1.2268798758459243, -0.5578149944602171, 0.2813910456659647),
  (-0.0405757452148008, 1.112286803280317, -0.0717110580655164),
  (-0.0763729366746601, -0.4214933324022432, 1.5869240198367816),
);
const _Mat _xyzToLms = (
  (0.819022437996703, 0.3619062600528904, -0.1288737815209879),
  (0.0329836539323885, 0.9292868615863434, 0.0361446663506424),
  (0.0481771893596242, 0.2642395317527308, 0.6335478284694309),
);
const _Mat _lmsToOklab = (
  (0.210454268309314, 0.7936177747023054, -0.0040720430116193),
  (1.9779985324311684, -2.42859224204858, 0.450593709617411),
  (0.0259040424655478, 0.7827717124575296, -0.8086757660831859),
);

// Chrome's route to sRGB: Bradford to D50, then Skia's fixed-point sRGB
// profile. See tool/make_tokens.mjs.
const _Mat _d65ToD50 = (
  (1.0479298208405488, 0.022946793341019088, -0.05019222954313557),
  (0.029627815688159344, 0.990434484573249, -0.01707382502938514),
  (-0.009243058152591178, 0.015055144896577895, 0.7518742899580008),
);
const _Mat _linSrgbToXyzD50 = (
  (0.436065674, 0.385147095, 0.143066406),
  (0.222488403, 0.716873169, 0.06060791),
  (0.013916016, 0.097076416, 0.714096069),
);
final _xyzD50ToLinSrgb = _invert(_linSrgbToXyzD50);
final _d50ToD65 = _invert(_d65ToD50);

_Mat _invert(_Mat m) {
  final ((a, b, c), (d, e, f), (g, h, i)) = m;
  final x = e * i - f * h;
  final y = f * g - d * i;
  final z = d * h - e * g;
  final det = a * x + b * y + c * z;
  return (
    (x / det, (c * h - b * i) / det, (b * f - c * e) / det),
    (y / det, (a * i - c * g) / det, (c * d - a * f) / det),
    (z / det, (b * g - a * h) / det, (a * e - b * d) / det),
  );
}

double _encode(double c) {
  final a = c.abs();
  final v = a > 0.0031308
      ? 1.055 * math.pow(a, 1 / 2.4).toDouble() - 0.055
      : 12.92 * a;
  return c < 0 ? -v : v;
}

double _decode(double c) {
  final a = c.abs();
  final v = a <= 0.04045 ? a / 12.92 : math.pow((a + 0.055) / 1.055, 2.4);
  return (c < 0 ? -v : v).toDouble();
}

double _cbrt(double x) =>
    x < 0 ? -math.pow(-x, 1 / 3).toDouble() : math.pow(x, 1 / 3).toDouble();

Color _fromOklab(_Vec lab, double alpha) {
  final lms = _mul(_oklabToLms, lab);
  final xyz = _mul(_lmsToXyz, (
    lms.$1 * lms.$1 * lms.$1,
    lms.$2 * lms.$2 * lms.$2,
    lms.$3 * lms.$3 * lms.$3,
  ));
  final rgb = _mul(_xyzD50ToLinSrgb, _mul(_d65ToD50, xyz));
  return _srgb(_encode(rgb.$1), _encode(rgb.$2), _encode(rgb.$3), alpha);
}

_Vec _toOklab(Color color) {
  final lin = (_decode(color.r), _decode(color.g), _decode(color.b));
  final lms = _mul(_xyzToLms, _mul(_d50ToD65, _mul(_linSrgbToXyzD50, lin)));
  return _mul(_lmsToOklab, (_cbrt(lms.$1), _cbrt(lms.$2), _cbrt(lms.$3)));
}

int _byte(double c) => (c.clamp(0.0, 1.0) * 255).round();

Color _srgb(double r, double g, double b, double alpha) =>
    Color.fromARGB(_byte(alpha), _byte(r), _byte(g), _byte(b));

(double, double, double) _hslToSrgb(double h, double s, double l) {
  double f(int n) {
    final k = (n + h / 30) % 12;
    final a = s * math.min(l, 1 - l);
    return l - a * math.max(-1.0, math.min(math.min(k - 3, 9 - k), 1.0));
  }

  return (f(0), f(8), f(4));
}

Color? _hex(String hex) {
  if (!RegExp(r'^[0-9a-f]+$').hasMatch(hex)) return null;
  final full = switch (hex.length) {
    3 || 4 => [for (final c in hex.split('')) '$c$c'].join(),
    6 || 8 => hex,
    _ => null,
  };
  if (full == null) return null;
  int at(int i) => int.parse(full.substring(i, i + 2), radix: 16);
  return Color.fromARGB(full.length == 8 ? at(6) : 255, at(0), at(2), at(4));
}

/// The channels and alpha of a color function: `a b c / d` or `a, b, c, d`.
(List<String>, double?)? _channels(String args) {
  final slash = args.split('/');
  if (slash.length > 2) return null;
  final main = slash[0].trim();
  final parts = main.contains(',')
      ? main.split(',').map((p) => p.trim()).toList()
      : main.split(RegExp(r'\s+'));
  String? alpha = slash.length == 2 ? slash[1].trim() : null;
  if (alpha == null && parts.length == 4) alpha = parts.removeLast();
  return (parts, alpha == null ? 1.0 : _number(alpha)?.clamp(0.0, 1.0));
}

double? _number(String token, {double percentOf = 1}) {
  if (token == 'none') return 0;
  if (token.endsWith('%')) {
    final v = double.tryParse(token.substring(0, token.length - 1));
    return v == null ? null : v / 100 * percentOf;
  }
  return double.tryParse(token);
}

double? _hue(String token) {
  if (token == 'none') return 0;
  for (final (unit, scale) in const [
    ('deg', 1.0),
    ('grad', 0.9),
    ('rad', 180 / math.pi),
    ('turn', 360.0),
  ]) {
    if (token.endsWith(unit)) {
      final v = double.tryParse(token.substring(0, token.length - unit.length));
      return v == null ? null : v * scale;
    }
  }
  return double.tryParse(token);
}

// CSS's basic color keywords, plus orange and transparent.
const _named = {
  'transparent': Color(0x00000000),
  'black': Color(0xFF000000),
  'silver': Color(0xFFC0C0C0),
  'gray': Color(0xFF808080),
  'grey': Color(0xFF808080),
  'white': Color(0xFFFFFFFF),
  'maroon': Color(0xFF800000),
  'red': Color(0xFFFF0000),
  'purple': Color(0xFF800080),
  'fuchsia': Color(0xFFFF00FF),
  'magenta': Color(0xFFFF00FF),
  'green': Color(0xFF008000),
  'lime': Color(0xFF00FF00),
  'olive': Color(0xFF808000),
  'yellow': Color(0xFFFFFF00),
  'navy': Color(0xFF000080),
  'blue': Color(0xFF0000FF),
  'teal': Color(0xFF008080),
  'aqua': Color(0xFF00FFFF),
  'cyan': Color(0xFF00FFFF),
  'orange': Color(0xFFFFA500),
};
