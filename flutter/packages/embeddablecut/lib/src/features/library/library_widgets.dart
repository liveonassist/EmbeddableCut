// SPDX-License-Identifier: MIT
//
// The pieces the library's tabs share: the web sidebar's tiles and section
// labels, sprite previews that play their sweep under a finger or pointer,
// the task bars, a spinner, and the Tailwind hues the web's previews and
// badges name outright.

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../i18n/strings.dart';
import '../../widgets/kit.dart';
import 'library_service.dart';

/// Tailwind's palette entries the web's library uses as literal hues (badges,
/// task bars, text previews): data colors, the same in both themes, as
/// Tailwind 4's theme.css resolves them in sRGB.
abstract final class TwColors {
  static const green400 = Color(0xFF05DF72);
  static const green500 = Color(0xFF00C950);
  static const green600 = Color(0xFF00A63E);
  static const green900 = Color(0xFF0D542B);
  static const green950 = Color(0xFF032E15);
  static const blue200 = Color(0xFFBEDBFF);
  static const blue500 = Color(0xFF2B7FFF);
  static const blue800 = Color(0xFF193CB8);
  static const purple500 = Color(0xFFAD46FF);
  static const purple400 = Color(0xFFC27AFF);
  static const cyan300 = Color(0xFF53EAFD);
  static const cyan500 = Color(0xFF00B8DB);
  static const cyan950 = Color(0xFF053345);
  static const sky400 = Color(0xFF00BCFF);
  static const sky500 = Color(0xFF00A6F4);
  static const violet100 = Color(0xFFEDE9FE);
  static const violet300 = Color(0xFFC4B4FF);
  static const violet400 = Color(0xFFA684FF);
  static const violet500 = Color(0xFF8E51FF);
  static const yellow300 = Color(0xFFFFDF20);
  static const yellow400 = Color(0xFFFDC700);
  static const yellow500 = Color(0xFFF0B100);
  static const yellow600 = Color(0xFFD08700);
  static const amber100 = Color(0xFFFEF3C6);
  static const amber200 = Color(0xFFFEE685);
  static const amber300 = Color(0xFFFFD230);
  static const amber500 = Color(0xFFFE9A00);
  static const emerald500 = Color(0xFF00BC7D);
  static const slate50 = Color(0xFFF8FAFC);
  static const slate100 = Color(0xFFF1F5F9);
  static const slate300 = Color(0xFFCAD5E2);
  static const slate600 = Color(0xFF45556C);
  static const slate800 = Color(0xFF1D293D);
  static const slate900 = Color(0xFF0F172B);
  static const slate950 = Color(0xFF020618);
  static const red300 = Color(0xFFFFA2A2);
  static const rose300 = Color(0xFFFFA1AD);
  static const neutral900 = Color(0xFF171717);
  static const white = Color(0xFFFFFFFF);
  static const black = Color(0xFF000000);

  /// The solid-color shape's own `bg-[#2d2d2d]`.
  static const solidShape = Color(0xFF2D2D2D);

  /// A task bar's `fillClass`.
  static Color task(String name) => switch (name) {
    'purple' => purple500,
    'cyan' => cyan500,
    'blue' => blue500,
    'sky' => sky500,
    'violet' => violet500,
    _ => green500,
  };
}

/// [key] from the web's strings, or [fallback] (with the same `{{name}}`
/// interpolation) where the web gives a `defaultValue` the strings lack.
String tx(
  BuildContext context,
  String key,
  String fallback, {
  Map<String, Object?> params = const {},
  int? count,
}) {
  final text = context.t(key, params: params, count: count);
  if (text != key) return text;
  final values = {'count': ?count, ...params};
  return fallback.replaceAllMapped(
    RegExp(r'\{\{\s*(\w+)\s*\}\}'),
    (m) => '${values[m.group(1)] ?? m.group(0)}',
  );
}

/// `text-[10px] font-medium text-muted-foreground uppercase tracking-wider`.
class SectionLabel extends StatelessWidget {
  const SectionLabel(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Text(
    text.toUpperCase(),
    style: ecText(
      10,
      weight: 500,
      tracking: EcTailwind.trackingWider,
      color: context.ec.colors.mutedForeground,
    ),
  );
}

/// The sidebar's preset tile: `rounded-md border bg-secondary/30
/// hover:bg-secondary/50 hover:border-primary/50 active:scale-[0.98]`, a
/// preview over a `text-[9px]` caption. A tap adds it; on touch the whole
/// tile takes the tap.
class CatalogTile extends StatelessWidget {
  const CatalogTile({
    super.key,
    required this.preview,
    required this.label,
    required this.onPressed,
    this.onLongPress,
    this.padding = 6,
    this.radius,
    this.tooltip,
    this.captionSize = 9,
    this.disabled = false,
    this.onHover,
  });

  final Widget preview;
  final String label;
  final VoidCallback? onPressed;
  final VoidCallback? onLongPress;
  final double padding;
  final double? radius;
  final String? tooltip;
  final double captionSize;

  /// Drawn as clickable but does nothing (`aria-disabled`), as the
  /// transitions panel's cards do without a target.
  final bool disabled;
  final ValueChanged<bool>? onHover;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final shape = BorderRadius.circular(radius ?? ec.radii.md);
    Widget tile = EcPressable(
      onPressed: disabled ? () {} : onPressed,
      onLongPress: onLongPress,
      borderRadius: shape,
      semanticLabel: label,
      builder: (context, interaction) => MouseRegion(
        onEnter: (_) => onHover?.call(true),
        onExit: (_) => onHover?.call(false),
        child: SignalBuilder(
          builder: (context) {
            final lit =
                interaction.hovered.value || interaction.press.down.value;
            return AnimatedContainer(
              duration: EcMotion.of(context, EcMotion.press),
              curve: EcMotion.pressCurve,
              padding: EdgeInsets.all(padding),
              decoration: BoxDecoration(
                color: c.secondary.withValues(alpha: lit ? 0.5 : 0.3),
                borderRadius: shape,
                border: Border.all(
                  color: lit ? c.primary.withValues(alpha: 0.5) : c.border,
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                spacing: 4,
                children: [
                  preview,
                  Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: ecText(
                      captionSize,
                      height: 1.25,
                      color: lit ? c.foreground : c.mutedForeground,
                    ),
                  ),
                ],
              ),
            );
          },
        ),
      ),
    );
    if (tooltip != null && tooltip!.isNotEmpty) {
      tile = EcTooltip(message: tooltip!, child: tile);
    }
    return tile;
  }
}

/// A grid of [children] in [columns] equal columns, `gap-1.5`: the
/// sidebar's `grid grid-cols-3`. More columns on a wide pane, so tiles stay
/// near the web's size.
class TileGrid extends StatelessWidget {
  const TileGrid({
    super.key,
    required this.children,
    this.columns = 3,
    this.gap = 6,
    this.maxTileWidth = 120,
  });

  final List<Widget> children;
  final int columns;
  final double gap;
  final double maxTileWidth;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final width = constraints.maxWidth;
      final count = math.max(
        columns,
        ((width + gap) / (maxTileWidth + gap)).floor(),
      );
      final tile = (width - gap * (count - 1)) / count;
      return Wrap(
        spacing: gap,
        runSpacing: gap,
        children: [
          for (final child in children) SizedBox(width: tile, child: child),
        ],
      );
    },
  );
}

/// `aspect-video rounded-sm`: a sprite tile, playing its sweep while
/// [active] (hovered, or held on touch), as the web's thumbnails do.
class SpritePreview extends StatefulWidget {
  const SpritePreview({
    super.key,
    required this.kind,
    required this.entry,
    required this.active,
    this.fallback,
  });

  /// `effects` or `transitions`.
  final String kind;
  final String entry;
  final bool active;

  /// Drawn when the catalog has no preview for [entry].
  final Widget? fallback;

  @override
  State<SpritePreview> createState() => _SpritePreviewState();
}

class _SpritePreviewState extends State<SpritePreview>
    with SingleTickerProviderStateMixin {
  /// One sweep there and back (`SWEEP_MS`, ping-ponged).
  static const _sweep = Duration(milliseconds: 2200);

  late final _ticker = AnimationController(vsync: this, duration: _sweep);
  final _frames = signal<Sprite?>(null);

  @override
  void didUpdateWidget(SpritePreview old) {
    super.didUpdateWidget(old);
    if (widget.active != old.active) _sync();
  }

  void _sync() {
    if (!widget.active || MediaQuery.disableAnimationsOf(context)) {
      _ticker.stop();
      _ticker.value = 0;
      return;
    }
    unawaited(
      context.services<LibraryService>().sweep(widget.kind, widget.entry).then((
        sprite,
      ) {
        if (!mounted || !widget.active) return;
        _frames.value = sprite;
        _ticker.repeat();
      }),
    );
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final posters = context.services<LibraryService>().posters(widget.kind);
    return AspectRatio(
      aspectRatio: 16 / 9,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(ec.radii.sm),
        child: ColoredBox(
          color: TwColors.black.withValues(alpha: 0.4),
          child: SignalBuilder(
            builder: (context) {
              final sprite = posters.value;
              final index = sprite?.index[widget.entry];
              if (sprite == null ||
                  index == null ||
                  !(index < sprite.length && sprite.drawn[index])) {
                return widget.fallback ?? const SizedBox.expand();
              }
              return AnimatedBuilder(
                animation: _ticker,
                builder: (context, _) {
                  final frames = _frames.value;
                  if (widget.active && frames != null && _ticker.isAnimating) {
                    final phase = _ticker.value * 2;
                    final t = phase <= 1 ? phase : 2 - phase;
                    final frame = (t * (frames.length - 1)).round();
                    return CustomPaint(
                      painter: _TilePainter(frames, frame),
                      size: Size.infinite,
                    );
                  }
                  return CustomPaint(
                    painter: _TilePainter(sprite, index),
                    size: Size.infinite,
                  );
                },
              );
            },
          ),
        ),
      ),
    );
  }
}

class _TilePainter extends CustomPainter {
  const _TilePainter(this.sprite, this.index);

  final Sprite sprite;
  final int index;

  @override
  void paint(Canvas canvas, Size size) => canvas.drawImageRect(
    sprite.image,
    sprite.tile(index),
    Offset.zero & size,
    Paint()..filterQuality = FilterQuality.medium,
  );

  @override
  bool shouldRepaint(_TilePainter old) =>
      old.sprite != sprite || old.index != index;
}

/// A tile whose preview plays while hovered or held: the effects and
/// transitions grids. Holding on touch shows the sweep, and lifting adds.
class SweepTile extends StatefulWidget {
  const SweepTile({
    super.key,
    required this.kind,
    required this.entry,
    required this.label,
    required this.onPressed,
    this.fallback,
    this.tooltip,
    this.disabled = false,
    this.padding = 6,
    this.captionSize = 9,
    this.radius,
  });

  final String kind;
  final String entry;
  final String label;
  final VoidCallback onPressed;
  final Widget? fallback;
  final String? tooltip;
  final bool disabled;
  final double padding;
  final double captionSize;
  final double? radius;

  @override
  State<SweepTile> createState() => _SweepTileState();
}

class _SweepTileState extends State<SweepTile> {
  final _active = signal(false);

  @override
  Widget build(BuildContext context) => Listener(
    // On touch, a held finger previews; a scroll takes the pointer away.
    onPointerDown: (event) {
      if (event.kind == PointerDeviceKind.touch) {
        Timer(const Duration(milliseconds: 250), () {
          if (mounted && _held) _active.value = true;
        });
        _held = true;
      }
    },
    onPointerUp: (_) => _release(),
    onPointerCancel: (_) => _release(),
    child: SignalBuilder(
      builder: (context) => CatalogTile(
        label: widget.label,
        tooltip: widget.tooltip,
        disabled: widget.disabled,
        padding: widget.padding,
        captionSize: widget.captionSize,
        radius: widget.radius,
        onHover: (hovered) => _active.value = hovered,
        onPressed: widget.onPressed,
        onLongPress: () => HapticFeedback.selectionClick(),
        preview: SpritePreview(
          kind: widget.kind,
          entry: widget.entry,
          active: _active.value,
          fallback: widget.fallback,
        ),
      ),
    ),
  );

  var _held = false;

  void _release() {
    _held = false;
    _active.value = false;
  }
}

/// `animate-spin` on Lucide's loader.
class Spinner extends StatefulWidget {
  const Spinner({super.key, this.size = 16, this.color});

  final double size;
  final Color? color;

  @override
  State<Spinner> createState() => _SpinnerState();
}

class _SpinnerState extends State<Spinner> with SingleTickerProviderStateMixin {
  late final _turns = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 1),
  )..repeat();

  @override
  void dispose() {
    _turns.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RotationTransition(
    turns: _turns,
    child: Icon(
      LucideIcons.loaderCircle,
      size: widget.size,
      color: widget.color ?? context.ec.colors.mutedForeground,
    ),
  );
}

/// `animate-pulse`: an indeterminate bar's third, fading.
class _Pulse extends StatefulWidget {
  const _Pulse({required this.child});

  final Widget child;

  @override
  State<_Pulse> createState() => _PulseState();
}

class _PulseState extends State<_Pulse> with SingleTickerProviderStateMixin {
  late final _beat = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 1),
  )..repeat(reverse: true);

  @override
  void dispose() {
    _beat.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FadeTransition(
    opacity: Tween(begin: 1.0, end: 0.5).animate(_beat),
    child: widget.child,
  );
}

/// The media library's background task bars (`BackgroundTaskProgress`).
class TaskBars extends StatelessWidget {
  const TaskBars({super.key, required this.onCancel});

  final void Function(String kind) onCancel;

  @override
  Widget build(BuildContext context) {
    final library = context.services<LibraryService>();
    return SignalBuilder(
      builder: (context) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final bar in library.tasks.value)
            _TaskBarView(
              key: ValueKey(bar.id),
              bar: bar,
              onCancel: () => onCancel(bar.id),
            ),
        ],
      ),
    );
  }
}

class _TaskBarView extends StatefulWidget {
  const _TaskBarView({super.key, required this.bar, required this.onCancel});

  final TaskBar bar;
  final VoidCallback onCancel;

  @override
  State<_TaskBarView> createState() => _TaskBarViewState();
}

class _TaskBarViewState extends State<_TaskBarView> {
  final _expanded = signal(false);

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final bar = widget.bar;
    final fill = TwColors.task(bar.color);
    final muted = EcType.xs.copyWith(color: c.mutedForeground);
    final icon = bar.spinner
        ? Spinner(size: 14, color: fill)
        : Icon(
            bar.icon == 'file-text' ? LucideIcons.fileText : LucideIcons.film,
            size: 14,
            color: fill,
          );
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: c.panelBg.withValues(alpha: 0.5),
        border: Border(top: BorderSide(color: c.border)),
      ),
      child: SignalBuilder(
        builder: (context) => Row(
          spacing: 8,
          children: [
            icon,
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    spacing: 8,
                    children: [
                      Expanded(
                        child: GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: bar.rows.isEmpty
                              ? null
                              : () => _expanded.value = !_expanded.value,
                          child: Row(
                            spacing: 4,
                            children: [
                              if (bar.rows.isNotEmpty)
                                AnimatedRotation(
                                  turns: _expanded.value ? 0.25 : 0,
                                  duration: EcMotion.of(
                                    context,
                                    EcMotion.colors,
                                  ),
                                  child: Icon(
                                    LucideIcons.chevronRight,
                                    size: 12,
                                    color: c.mutedForeground,
                                  ),
                                ),
                              Flexible(
                                child: Text(
                                  bar.label,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: muted,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      for (final meta in bar.meta)
                        Text(
                          meta,
                          style: muted.copyWith(fontFeatures: EcType.tabular),
                        ),
                      if (bar.cancel case final label?)
                        GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: widget.onCancel,
                          child: EcTapTarget(
                            child: Text(
                              label,
                              style: muted.copyWith(color: c.mutedForeground),
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  _ProgressLine(
                    percent: bar.indeterminate ? null : bar.percent,
                    fill: fill,
                  ),
                  if (_expanded.value && bar.rows.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    for (final row in bar.rows)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 4),
                        child: Row(
                          spacing: 8,
                          children: [
                            Expanded(
                              child: Text(
                                row.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: muted,
                              ),
                            ),
                            if (row.detail case final detail?)
                              Text(detail, style: muted),
                            Text(
                              row.value,
                              style: muted.copyWith(
                                fontFeatures: EcType.tabular,
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// `h-1 rounded-full bg-secondary`, filled to [percent], or a pulsing third
/// when null.
class _ProgressLine extends StatelessWidget {
  const _ProgressLine({required this.percent, required this.fill});

  final double? percent;
  final Color fill;

  @override
  Widget build(BuildContext context) {
    final bar = ClipRRect(
      borderRadius: BorderRadius.circular(999),
      child: SizedBox(
        height: 4,
        child: ColoredBox(
          color: context.ec.colors.secondary,
          child: TweenAnimationBuilder<double>(
            tween: Tween(end: ((percent ?? 33) / 100).clamp(0.0, 1.0)),
            duration: EcMotion.of(context, const Duration(milliseconds: 300)),
            builder: (context, value, _) => FractionallySizedBox(
              alignment: Alignment.centerLeft,
              widthFactor: value,
              child: ColoredBox(color: fill),
            ),
          ),
        ),
      ),
    );
    return percent == null ? _Pulse(child: bar) : bar;
  }
}

/// The library's inline notices (`mx-4 mt-3 p-2.5 rounded text-xs`), tinted
/// by [type]: `info` primary, `warning` yellow, `success` green, else
/// destructive.
class NoticeBanner extends StatelessWidget {
  const NoticeBanner({
    super.key,
    required this.type,
    required this.message,
    required this.onDismiss,
    this.child,
    this.dismissLabel,
  });

  final String type;
  final String message;
  final VoidCallback onDismiss;
  final Widget? child;

  /// A text button (the error's `Dismiss`) in place of the X.
  final String? dismissLabel;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final light = context.ec.brightness == Brightness.light;
    final (
      Color tint,
      Color text,
      double fillAlpha,
      double borderAlpha,
    ) = switch (type) {
      'info' => (c.primary, c.primary, 0.1, 0.3),
      'warning' => (
        TwColors.yellow500,
        light ? TwColors.yellow600 : TwColors.yellow400,
        0.1,
        0.3,
      ),
      'success' => (
        TwColors.green500,
        light ? TwColors.green600 : TwColors.green400,
        0.1,
        0.3,
      ),
      _ => (c.destructive, c.destructive, 0.1, 0.5),
    };
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: tint.withValues(alpha: fillAlpha),
        borderRadius: BorderRadius.circular(EcRadii.rounded),
        border: Border.all(color: tint.withValues(alpha: borderAlpha)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 8,
        children: [
          if (dismissLabel == null)
            Padding(
              padding: const EdgeInsets.only(top: 1),
              child: Icon(LucideIcons.info, size: 14, color: tint),
            ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  message,
                  maxLines: dismissLabel == null ? 2 : null,
                  overflow: dismissLabel == null ? TextOverflow.ellipsis : null,
                  style: EcType.xs.copyWith(color: text, height: 1.625),
                ),
                ?child,
              ],
            ),
          ),
          if (dismissLabel case final label?)
            EcButton(
              label: label,
              variant: EcButtonVariant.ghost,
              size: EcButtonSize.sm,
              onPressed: onDismiss,
            )
          else
            EcIconButton(
              icon: LucideIcons.x,
              label: context.t('media.library.dismiss'),
              dimension: 20,
              iconSize: 14,
              onPressed: onDismiss,
            ),
        ],
      ),
    );
  }
}

/// The sidebar's compact search box: `h-7 pl-8 text-xs`, a search icon in
/// front and a clear button once there's text. Taller on touch.
class SearchField extends StatefulWidget {
  const SearchField({
    super.key,
    required this.value,
    required this.onChanged,
    required this.placeholder,
    this.onSubmitted,
    this.filled = true,
  });

  final String value;
  final ValueChanged<String> onChanged;
  final ValueChanged<String>? onSubmitted;
  final String placeholder;

  /// `bg-secondary`, as the media search sets it.
  final bool filled;

  @override
  State<SearchField> createState() => _SearchFieldState();
}

class _SearchFieldState extends State<SearchField> {
  late final _text = TextEditingController(text: widget.value);
  final _focus = FocusNode();
  final _focused = signal(false);

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => _focused.value = _focus.hasFocus);
  }

  @override
  void didUpdateWidget(SearchField old) {
    super.didUpdateWidget(old);
    if (widget.value != _text.text) _text.text = widget.value;
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = context.density.isTouch;
    final style = (touch ? EcType.base : EcType.xs).copyWith(
      color: c.foreground,
    );
    return SignalBuilder(
      builder: (context) => Container(
        height: touch ? 40 : 28,
        decoration: BoxDecoration(
          color: widget.filled ? c.secondary : null,
          borderRadius: BorderRadius.circular(ec.radii.md),
          border: Border.all(color: _focused.value ? c.primary : c.border),
        ),
        child: Row(
          children: [
            Padding(
              padding: const EdgeInsets.only(left: 10, right: 6),
              child: Icon(
                LucideIcons.search,
                size: 14,
                color: _focused.value ? c.primary : c.mutedForeground,
              ),
            ),
            Expanded(
              child: TextField(
                controller: _text,
                focusNode: _focus,
                onChanged: widget.onChanged,
                onSubmitted: widget.onSubmitted,
                textInputAction: TextInputAction.search,
                style: style,
                cursorColor: c.foreground,
                cursorWidth: 1,
                decoration: InputDecoration.collapsed(
                  hintText: widget.placeholder,
                  hintStyle: style.copyWith(color: c.mutedForeground),
                ),
              ),
            ),
            if (widget.value.isNotEmpty)
              EcIconButton(
                icon: LucideIcons.x,
                label: tx(context, 'common.clear', 'Clear'),
                dimension: touch ? 36 : 22,
                iconSize: 12,
                onPressed: () {
                  _text.clear();
                  widget.onChanged('');
                },
              ),
          ],
        ),
      ),
    );
  }
}

/// [child] under [origin]'s editor: for what a dialog, sheet or popover
/// builds, as routes sit above the editor's scope.
Widget scoped(BuildContext origin, Widget child) =>
    EditorScope(controller: origin.editor, child: child);
