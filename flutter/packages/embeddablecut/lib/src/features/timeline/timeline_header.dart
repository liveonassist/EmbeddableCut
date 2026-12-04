// SPDX-License-Identifier: MIT
//
// The bar over the tracks (timeline-header.svelte and
// timeline-header-zoom-controls.svelte): the tools, history, in and out,
// markers, snapping, linked selection, and zoom, each behind its feature id.
// A phone keeps the tools and the selection's quick actions and folds the
// rest into a menu.

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart'
    show defaultTargetPlatform, TargetPlatform;
import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../engine/engine_state.dart';
import '../../host/customization.dart';
import '../../layout/window.dart';
import '../../theme/ec_theme.dart';
import '../../theme/lucide.g.dart';
import '../../theme/motion.dart';
import '../../theme/tokens.g.dart';
import '../../theme/type.dart';
import '../../widgets/ec_menu.dart';
import '../../widgets/ec_overlay.dart';
import '../../widgets/ec_press.dart';
import '../../widgets/ec_slider.dart';
import '../../widgets/ec_surface.dart';
import '../../widgets/ec_tooltip.dart';
import 'timeline_math.dart';
import 'timeline_services.dart';
import 'timeline_style.dart';
import 'timeline_viewport.dart';

bool get _mac =>
    defaultTargetPlatform == TargetPlatform.macOS ||
    defaultTargetPlatform == TargetPlatform.iOS;

/// `<Button variant="ghost" size="icon">` at `toolbarButtonSize`, lit
/// `bg-primary text-primary-foreground hover:bg-primary/90` when active.
class TimelineToolButton extends StatelessWidget {
  const TimelineToolButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.icon,
    this.child,
    this.active,
    this.tooltip,
  });

  final String label;
  final IconData? icon;

  /// Drawn instead of [icon] (the bracket glyphs, the trim-edit icon).
  final Widget? child;
  final VoidCallback? onPressed;

  /// A toggle's state; null for a plain button.
  final bool? active;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = context.density.isTouch;
    final size = touch ? 32.0 : TimelineMetrics.toolbarButtonSize;
    final iconSize = touch ? 18.0 : 14.0;
    final on = active ?? false;
    final enabled = onPressed != null;
    final radius = BorderRadius.circular(ec.radii.md);
    final inherited = DefaultTextStyle.of(context).style.color ?? c.foreground;
    Widget button = EcPressable(
      onPressed: onPressed,
      borderRadius: radius,
      semanticLabel: label,
      toggled: active,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hovered = interaction.hovered.value && enabled;
          final background = on
              ? (hovered ? c.primary.withValues(alpha: 0.9) : c.primary)
              : (hovered ? c.accent : const Color(0x00000000));
          final foreground = on
              ? c.primaryForeground
              : (hovered ? c.accentForeground : inherited);
          return EcSurface(
            duration: EcMotion.of(context, EcMotion.press),
            curve: EcMotion.pressCurve,
            decoration: BoxDecoration(color: background, borderRadius: radius),
            child: SizedBox.square(
              dimension: size,
              child: Center(
                child: IconTheme.merge(
                  data: IconThemeData(size: iconSize, color: foreground),
                  child: DefaultTextStyle.merge(
                    style: TextStyle(color: foreground),
                    child:
                        child ?? Icon(icon, size: iconSize, color: foreground),
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
    button = EcTooltip(message: tooltip ?? label, child: button);
    return EcDisabled(disabled: !enabled, child: button);
  }
}

/// The trim-edit tool's own icon: a bar between two arrowheads.
class _TrimEditIcon extends StatelessWidget {
  const _TrimEditIcon();

  @override
  Widget build(BuildContext context) {
    final theme = IconTheme.of(context);
    return CustomPaint(
      size: Size.square(theme.size ?? 14),
      painter: _TrimEditPainter(theme.color ?? const Color(0xFFFFFFFF)),
    );
  }
}

class _TrimEditPainter extends CustomPainter {
  const _TrimEditPainter(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 24);
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        const Rect.fromLTWH(10.6, 4, 2.8, 16),
        const Radius.circular(0.75),
      ),
      Paint()..color = color.withValues(alpha: color.a * 0.72),
    );
    final paint = Paint()..color = color;
    canvas.drawPath(
      Path()
        ..moveTo(9, 7)
        ..lineTo(3, 12)
        ..lineTo(9, 17)
        ..close(),
      paint,
    );
    canvas.drawPath(
      Path()
        ..moveTo(15, 7)
        ..lineTo(21, 12)
        ..lineTo(15, 17)
        ..close(),
      paint,
    );
  }

  @override
  bool shouldRepaint(_TrimEditPainter oldDelegate) =>
      oldDelegate.color != color;
}

/// `<Separator orientation="vertical" class="h-5 mx-1.5" />`
class _Divider extends StatelessWidget {
  const _Divider();

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 6),
    child: SizedBox(
      width: 1,
      height: 20,
      child: ColoredBox(color: context.ec.colors.border),
    ),
  );
}

class TimelineHeader extends StatelessWidget {
  const TimelineHeader({super.key, required this.timeline});

  final TimelineServices timeline;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final touch = context.density.isTouch;
    final compact = context.windowClass.isCompact;
    return Container(
      height: touch ? 44 : TimelineMetrics.headerHeight,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.border)),
      ),
      child: Semantics(
        container: true,
        label: timeline.tr('timeline.header.controls'),
        child: compact
            ? _CompactHeader(timeline: timeline)
            : _WideHeader(timeline: timeline),
      ),
    );
  }
}

/// What the header's controls read and do, shared by both layouts.
class _Controls {
  _Controls(this.t);

  final TimelineServices t;

  String tr(String key) => t.tr(key);
  EngineState get engine => t.engine;
  EditorFeatures get features => t.customization.features.value;

  bool shows(String id) => features.mode(id) != FeatureMode.hidden;
  bool on(String id) => features.mode(id) == FeatureMode.on;

  void fire(String action, [List<Object?> args = const []]) =>
      unawaited(t.invoke(action, args).catchError((_) => null));

  void setTool(EditTool tool) {
    final current = engine.activeTool.peek();
    fire('selection.setActiveTool', [
      tool == EditTool.select || current != tool ? tool.wire : 'select',
    ]);
  }

  String? hotkey(String key) {
    final binding = t.hotkeys.binding(key);
    return binding.isEmpty ? null : formatHotkey(binding, mac: _mac);
  }

  List<Widget> tools() {
    final tool = engine.activeTool.value;
    Widget button(
      EditTool value,
      String label, {
      IconData? icon,
      Widget? child,
      String? feature,
    }) => TimelineToolButton(
      label: label,
      icon: icon,
      active: tool == value,
      onPressed: feature == null || on(feature) ? () => setTool(value) : null,
      child: child,
    );
    return [
      button(
        EditTool.select,
        tr('timeline.header.selectTool'),
        icon: LucideIcons.mousePointer2,
      ),
      if (shows('timeline.trim-tool'))
        button(
          EditTool.trimEdit,
          tr('timeline.header.trimEditTool'),
          feature: 'timeline.trim-tool',
          child: const _TrimEditIcon(),
        ),
      if (shows('timeline.razor'))
        button(
          EditTool.razor,
          tr('timeline.header.razorTool'),
          feature: 'timeline.razor',
          child: Transform.rotate(
            angle: -math.pi / 2,
            child: const Icon(LucideIcons.scissors),
          ),
        ),
      if (shows('timeline.rate-stretch'))
        button(
          EditTool.rateStretch,
          tr('timeline.header.rateStretchTool'),
          feature: 'timeline.rate-stretch',
          icon: LucideIcons.gauge,
        ),
    ];
  }

  List<Widget> history() => [
    TimelineToolButton(
      label: tr('timeline.header.undo'),
      icon: LucideIcons.undo2,
      onPressed: engine.canUndo.value && on('timeline.history')
          ? () => fire('history.undo')
          : null,
    ),
    TimelineToolButton(
      label: tr('timeline.header.redo'),
      icon: LucideIcons.redo2,
      onPressed: engine.canRedo.value && on('timeline.history')
          ? () => fire('history.redo')
          : null,
    ),
  ];

  List<Widget> inOut(BuildContext context) {
    final style = ecText(
      EcTailwind.textSm.size,
      weight: 700,
      height: EcTailwind.textSm.height,
    );
    final enabled = on('timeline.in-out');
    return [
      TimelineToolButton(
        label: tr('timeline.header.setInPoint'),
        onPressed: enabled
            ? () => fire('timeline.setInPoint', [engine.currentFrame.peek()])
            : null,
        child: Text(
          '[',
          style: style.copyWith(color: EcFixedColors.timelineIn),
        ),
      ),
      TimelineToolButton(
        label: tr('timeline.header.setOutPoint'),
        onPressed: enabled
            ? () => fire('timeline.setOutPoint', [engine.currentFrame.peek()])
            : null,
        child: Text(
          ']',
          style: style.copyWith(color: EcFixedColors.timelineOut),
        ),
      ),
      TimelineToolButton(
        label: tr('timeline.header.clearInOutPoints'),
        icon: LucideIcons.x,
        onPressed:
            enabled &&
                (engine.inPoint.value != null || engine.outPoint.value != null)
            ? () => fire('timeline.clearInOutPoints')
            : null,
      ),
    ];
  }

  List<Widget> markers() {
    final enabled = on('timeline.markers');
    final selected = engine.selectedMarkerId.value;
    return [
      TimelineToolButton(
        label: tr('timeline.header.addMarker'),
        onPressed: enabled
            ? () => fire('timeline.addMarker', [engine.currentFrame.peek()])
            : null,
        child: const Icon(
          LucideIcons.flag,
          color: EcFixedColors.timelineMarker,
        ),
      ),
      TimelineToolButton(
        label: tr('timeline.header.removeSelectedMarker'),
        icon: LucideIcons.flagOff,
        onPressed: enabled && selected != null
            ? () {
                fire('timeline.removeMarker', [selected]);
                fire('selection.clearSelection');
              }
            : null,
      ),
      TimelineToolButton(
        label: tr('timeline.header.clearAllMarkers'),
        icon: LucideIcons.x,
        onPressed: enabled && engine.markers.value.isNotEmpty
            ? () => fire('timeline.clearAllMarkers')
            : null,
      ),
    ];
  }

  Widget snap() {
    final snapOn = engine.snapEnabled.value;
    return TimelineToolButton(
      label: snapOn
          ? tr('timeline.header.disableSnapping')
          : tr('timeline.header.enableSnapping'),
      tooltip: snapOn
          ? tr('timeline.header.snapEnabled')
          : tr('timeline.header.snapDisabled'),
      icon: LucideIcons.magnet,
      active: snapOn,
      onPressed: on('timeline.snap') ? () => fire('timeline.toggleSnap') : null,
    );
  }

  Widget audioSkimming() {
    final skimOn = engine.audioSkimmingEnabled.value;
    return TimelineToolButton(
      label: skimOn
          ? tr('timeline.header.disableAudioSkimming')
          : tr('timeline.header.enableAudioSkimming'),
      tooltip: skimOn
          ? tr('timeline.header.audioSkimmingEnabled')
          : tr('timeline.header.audioSkimmingDisabled'),
      icon: LucideIcons.volume2,
      active: skimOn,
      onPressed: on('timeline.audio-skimming')
          ? () => fire('timeline.toggleAudioSkimming')
          : null,
    );
  }

  Widget linkedSelection() {
    final linkedOn = engine.linkedSelectionEnabled.value;
    return TimelineToolButton(
      label: linkedOn
          ? tr('timeline.header.disableLinkedSelection')
          : tr('timeline.header.enableLinkedSelection'),
      tooltip: t.tr(
        'timeline.header.linkedSelectionTooltip',
        params: {
          'state': tr(
            linkedOn
                ? 'timeline.header.linkedSelectionOn'
                : 'timeline.header.linkedSelectionOff',
          ),
          'shortcut': hotkey('TOGGLE_LINKED_SELECTION') ?? '',
        },
      ),
      icon: LucideIcons.link2,
      active: linkedOn,
      onPressed: on('timeline.linked-selection')
          ? () => fire('editor.setLinkedSelectionEnabled', [!linkedOn])
          : null,
    );
  }
}

class _WideHeader extends StatelessWidget {
  const _WideHeader({required this.timeline});

  final TimelineServices timeline;

  @override
  Widget build(BuildContext context) =>
      SignalBuilder(builder: (context) => _build(context));

  Widget _build(BuildContext context) {
    final c = context.ec.colors;
    final controls = _Controls(timeline);
    const gap = SizedBox(width: 4);
    List<Widget> spaced(List<Widget> buttons) => [
      for (final (i, b) in buttons.indexed) ...[if (i > 0) gap, b],
    ];
    return Row(
      children: [
        // `text-xs font-semibold tracking-wide uppercase text-muted-foreground`
        Icon(LucideIcons.film, size: 12, color: c.mutedForeground),
        const SizedBox(width: 8),
        Text(
          timeline.tr('timeline.header.title').toUpperCase(),
          style: ecText(
            EcTailwind.textXs.size,
            weight: 600,
            height: EcTailwind.textXs.height,
            tracking: EcTailwind.trackingWide,
            color: c.mutedForeground,
          ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Center(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ...spaced(controls.tools()),
                  const _Divider(),
                  if (controls.shows('timeline.history')) ...[
                    ...spaced(controls.history()),
                    const _Divider(),
                  ],
                  if (controls.shows('timeline.in-out')) ...[
                    ...spaced(controls.inOut(context)),
                    const _Divider(),
                  ],
                  if (controls.shows('timeline.markers')) ...[
                    ...spaced(controls.markers()),
                    const _Divider(),
                  ],
                  if (controls.shows('timeline.snap')) controls.snap(),
                  if (controls.shows('timeline.audio-skimming')) ...[
                    gap,
                    controls.audioSkimming(),
                  ],
                  const _Divider(),
                  if (controls.shows('timeline.linked-selection'))
                    controls.linkedSelection(),
                ],
              ),
            ),
          ),
        ),
        const SizedBox(width: 12),
        _ZoomControls(timeline: timeline),
      ],
    );
  }
}

/// The zoom out and in buttons, the log-scale slider, and zoom to fit.
class _ZoomControls extends StatelessWidget {
  const _ZoomControls({required this.timeline});

  final TimelineServices timeline;

  TimelineViewport get viewport => timeline.viewport;

  String tr(String key) => timeline.tr(key);

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      TimelineToolButton(
        label: tr('timeline.header.zoomOut'),
        icon: LucideIcons.zoomOut,
        onPressed: viewport.zoomOut,
      ),
      const SizedBox(width: 6),
      SizedBox(
        width: 96,
        child: SignalBuilder(
          builder: (context) => EcSlider(
            value: TimelineViewport.zoomToSlider(viewport.zoomLevel.value),
            min: 0,
            max: 1,
            step: 0.005,
            semanticLabel: tr('timeline.header.zoomSlider'),
            onChanged: (value) => viewport.zoomAroundPlayhead(
              TimelineViewport.sliderToZoom(value),
            ),
          ),
        ),
      ),
      const SizedBox(width: 6),
      TimelineToolButton(
        label: tr('timeline.header.zoomIn'),
        icon: LucideIcons.zoomIn,
        onPressed: viewport.zoomIn,
      ),
      const SizedBox(width: 6),
      TimelineToolButton(
        label: tr('timeline.header.zoomToFit'),
        icon: LucideIcons.maximize2,
        onPressed: viewport.zoomToFit,
      ),
    ],
  );
}

/// A phone's header: the tools, the selection's quick actions while there
/// is one, and everything else in a menu.
class _CompactHeader extends StatelessWidget {
  const _CompactHeader({required this.timeline});

  final TimelineServices timeline;

  @override
  Widget build(BuildContext context) =>
      SignalBuilder(builder: (context) => _build(context));

  Widget _build(BuildContext context) {
    final controls = _Controls(timeline);
    final engine = timeline.engine;
    final session = timeline.session;
    final hasSelection = engine.selectedItemIds.value.isNotEmpty;
    final touch = context.density.isTouch;
    const gap = SizedBox(width: 4);
    final quick = <Widget>[
      if (touch)
        TimelineToolButton(
          label: 'Select more',
          icon: LucideIcons.listChecks,
          active: session.multiSelect.value,
          onPressed: () =>
              session.multiSelect.value = !session.multiSelect.peek(),
        ),
      if (hasSelection) ...[
        if (controls.shows('timeline.razor'))
          TimelineToolButton(
            label: timeline.tr(
              'projects.settings.hotkeys.items.splitAtPlayhead',
            ),
            icon: LucideIcons.squareSplitHorizontal,
            onPressed: controls.on('timeline.razor')
                ? () => unawaited(
                    session.splitSelectionAtPlayhead().catchError((_) {}),
                  )
                : null,
          ),
        if (controls.shows('clip.clipboard'))
          TimelineToolButton(
            label: timeline.tr('projects.card.duplicate'),
            icon: LucideIcons.copyPlus,
            onPressed: controls.on('clip.clipboard')
                ? () =>
                      unawaited(session.duplicateSelection().catchError((_) {}))
                : null,
          ),
        if (controls.shows('clip.delete'))
          TimelineToolButton(
            label: timeline.tr('common.delete'),
            icon: LucideIcons.trash2,
            onPressed: session.canDelete()
                ? () => unawaited(session.deleteSelection().catchError((_) {}))
                : null,
          ),
      ],
    ];
    return Row(
      children: [
        Expanded(
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (final (i, b) in controls.tools().indexed) ...[
                  if (i > 0) gap,
                  b,
                ],
                if (quick.isNotEmpty) const _Divider(),
                for (final (i, b) in quick.indexed) ...[if (i > 0) gap, b],
              ],
            ),
          ),
        ),
        gap,
        if (controls.shows('timeline.snap')) controls.snap(),
        gap,
        Builder(
          builder: (anchor) => TimelineToolButton(
            label: 'More',
            icon: LucideIcons.ellipsis,
            onPressed: () => showEcMenu(
              context: anchor,
              anchor: ecAnchorRect(anchor),
              align: EcAlign.end,
              entries: _overflow(controls),
            ),
          ),
        ),
      ],
    );
  }

  List<EcMenuEntry> _overflow(_Controls controls) {
    final engine = controls.engine;
    final viewport = timeline.viewport;
    final entries = <EcMenuEntry>[];
    // A phone has no keyboard for the clipboard's shortcuts. The web has no
    // short labels for these; they stay English.
    if (controls.shows('clip.clipboard')) {
      final on = controls.on('clip.clipboard');
      final selected = engine.selectedItemIds.peek().isNotEmpty;
      void run(Future<void> Function() action) =>
          unawaited(action().catchError((_) {}));
      entries
        ..add(
          EcMenuItem(
            label: 'Copy',
            icon: LucideIcons.copy,
            shortcut: controls.hotkey('COPY'),
            enabled: on && selected,
            onSelected: () => run(timeline.copy),
          ),
        )
        ..add(
          EcMenuItem(
            label: 'Cut',
            icon: LucideIcons.scissors,
            shortcut: controls.hotkey('CUT'),
            enabled: on && selected && controls.on('clip.delete'),
            onSelected: () => run(timeline.cut),
          ),
        )
        ..add(
          EcMenuItem(
            label: 'Paste',
            icon: LucideIcons.clipboardPaste,
            shortcut: controls.hotkey('PASTE'),
            enabled: on,
            onSelected: () => run(timeline.paste),
          ),
        )
        ..add(const EcMenuSeparator());
    }
    if (controls.shows('timeline.history')) {
      entries
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.undo'),
            icon: LucideIcons.undo2,
            shortcut: controls.hotkey('UNDO'),
            enabled: engine.canUndo.peek() && controls.on('timeline.history'),
            onSelected: () => controls.fire('history.undo'),
          ),
        )
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.redo'),
            icon: LucideIcons.redo2,
            shortcut: controls.hotkey('REDO'),
            enabled: engine.canRedo.peek() && controls.on('timeline.history'),
            onSelected: () => controls.fire('history.redo'),
          ),
        )
        ..add(const EcMenuSeparator());
    }
    if (controls.shows('timeline.in-out')) {
      final on = controls.on('timeline.in-out');
      entries
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.setInPoint'),
            enabled: on,
            onSelected: () => controls.fire('timeline.setInPoint', [
              engine.currentFrame.peek(),
            ]),
          ),
        )
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.setOutPoint'),
            enabled: on,
            onSelected: () => controls.fire('timeline.setOutPoint', [
              engine.currentFrame.peek(),
            ]),
          ),
        )
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.clearInOutPoints'),
            enabled:
                on &&
                (engine.inPoint.peek() != null ||
                    engine.outPoint.peek() != null),
            onSelected: () => controls.fire('timeline.clearInOutPoints'),
          ),
        )
        ..add(const EcMenuSeparator());
    }
    if (controls.shows('timeline.markers')) {
      final on = controls.on('timeline.markers');
      final selected = engine.selectedMarkerId.peek();
      entries
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.addMarker'),
            icon: LucideIcons.flag,
            enabled: on,
            onSelected: () => controls.fire('timeline.addMarker', [
              engine.currentFrame.peek(),
            ]),
          ),
        )
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.removeSelectedMarker'),
            icon: LucideIcons.flagOff,
            enabled: on && selected != null,
            onSelected: () {
              controls.fire('timeline.removeMarker', [selected]);
              controls.fire('selection.clearSelection');
            },
          ),
        )
        ..add(
          EcMenuItem(
            label: controls.tr('timeline.header.clearAllMarkers'),
            enabled: on && engine.markers.peek().isNotEmpty,
            onSelected: () => controls.fire('timeline.clearAllMarkers'),
          ),
        )
        ..add(const EcMenuSeparator());
    }
    if (controls.shows('timeline.audio-skimming')) {
      entries.add(
        EcMenuCheckboxItem(
          label: controls.tr('timeline.header.audioSkimmingEnabled'),
          checked: engine.audioSkimmingEnabled.peek(),
          enabled: controls.on('timeline.audio-skimming'),
          onChanged: (_) => controls.fire('timeline.toggleAudioSkimming'),
        ),
      );
    }
    if (controls.shows('timeline.linked-selection')) {
      entries.add(
        EcMenuCheckboxItem(
          label: controls.tr('timeline.header.linkedSelectionOn'),
          checked: engine.linkedSelectionEnabled.peek(),
          enabled: controls.on('timeline.linked-selection'),
          onChanged: (value) =>
              controls.fire('editor.setLinkedSelectionEnabled', [value]),
        ),
      );
    }
    entries
      ..add(const EcMenuSeparator())
      ..add(
        EcMenuItem(
          label: controls.tr('timeline.header.zoomIn'),
          icon: LucideIcons.zoomIn,
          onSelected: viewport.zoomIn,
        ),
      )
      ..add(
        EcMenuItem(
          label: controls.tr('timeline.header.zoomOut'),
          icon: LucideIcons.zoomOut,
          onSelected: viewport.zoomOut,
        ),
      )
      ..add(
        EcMenuItem(
          label: controls.tr('timeline.header.zoomToFit'),
          icon: LucideIcons.maximize2,
          onSelected: viewport.zoomToFit,
        ),
      );
    return entries;
  }
}
