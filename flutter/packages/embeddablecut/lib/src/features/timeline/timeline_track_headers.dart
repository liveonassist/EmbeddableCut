// SPDX-License-Identifier: MIT
//
// The column left of the tracks (timeline.svelte's sidebar, track-header.svelte):
// the track size and add/remove controls beside the ruler, then a header per
// track, scrolled with its section. A phone gets a narrow header with the
// name and state; its toggles move into the track's menu.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../layout/window.dart';
import '../../models/timeline.dart';
import '../../theme/ec_theme.dart';
import '../../theme/lucide.g.dart';
import '../../theme/motion.dart';
import '../../theme/tokens.g.dart';
import '../../theme/type.dart';
import 'timeline_session.dart';
import '../../widgets/ec_menu.dart';
import '../../widgets/ec_overlay.dart';
import '../../widgets/ec_press.dart';
import '../../widgets/ec_surface.dart';
import '../../widgets/ec_tooltip.dart';
import 'timeline_math.dart';
import 'timeline_menus.dart';
import 'timeline_services.dart';
import 'timeline_style.dart';
import 'timeline_viewport.dart';

/// `<Button variant="ghost" size="icon" class="h-6 w-6">` and the header's
/// `rounded hover:bg-secondary` buttons.
class _SmallButton extends StatelessWidget {
  const _SmallButton({
    required this.label,
    required this.icon,
    required this.onPressed,
    this.size = 24,
    this.color,
    this.hover,
    this.radius,
  });

  final String label;
  final IconData icon;
  final VoidCallback? onPressed;
  final double size;
  final Color? color;
  final Color? hover;
  final double? radius;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final r = BorderRadius.circular(radius ?? ec.radii.md);
    final enabled = onPressed != null;
    final button = EcPressable(
      onPressed: onPressed,
      borderRadius: r,
      semanticLabel: label,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final lit = interaction.hovered.value && enabled;
          return EcSurface(
            duration: EcMotion.of(context, EcMotion.press),
            curve: EcMotion.pressCurve,
            decoration: BoxDecoration(
              color: lit ? (hover ?? c.accent) : const Color(0x00000000),
              borderRadius: r,
            ),
            child: SizedBox.square(
              dimension: size,
              child: Icon(
                icon,
                size: 12,
                color: color ?? (lit ? c.accentForeground : c.foreground),
              ),
            ),
          );
        },
      ),
    );
    return EcDisabled(
      disabled: !enabled,
      child: EcTooltip(message: label, child: button),
    );
  }
}

/// The sidebar's row beside the ruler: Track size, Add track, Remove.
class TimelineSidebarTop extends StatelessWidget {
  const TimelineSidebarTop({super.key, required this.timeline});

  final TimelineServices timeline;

  static const _sizes = [
    ('compact', 'timeline.trackSize.compact', LucideIcons.rows4),
    ('medium', 'timeline.trackSize.medium', LucideIcons.rows3),
    ('large', 'timeline.trackSize.large', LucideIcons.rows2),
  ];

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final compact = context.windowClass.isCompact;
    final engine = timeline.engine;
    return Container(
      height: TimelineMetrics.tracksHeaderHeight,
      padding: EdgeInsets.symmetric(horizontal: compact ? 4 : 12),
      decoration: BoxDecoration(
        color: c.secondary.withValues(alpha: 0.2),
        border: Border(bottom: BorderSide(color: c.border)),
      ),
      child: SignalBuilder(
        builder: (context) {
          final features = timeline.customization.features.value;
          final preset =
              '${engine.editor.value['trackSizePreset'] ?? 'medium'}';
          final tracks = engine.tracks.value;
          final removable = engine.selectedTrackIds.value.isNotEmpty
              ? engine.selectedTrackIds.value
              : [?engine.activeTrackId.value];
          final addMode = features.mode('track.add');
          final deleteMode = features.mode('track.delete');
          final removeLabel = engine.selectedTrackIds.value.length > 1
              ? timeline.tr(
                  'timeline.removeSelectedTracks',
                  params: {'count': engine.selectedTrackIds.value.length},
                )
              : timeline.tr('timeline.removeActiveTrack');
          void remove() =>
              unawaited(timeline.removeTracks(removable).catchError((_) {}));
          List<EcMenuEntry> sizeEntries() => [
            for (final (id, label, icon) in _sizes)
              EcMenuItem(
                label: timeline.tr(label),
                icon: icon,
                shortcut: preset == id ? '✓' : null,
                onSelected: () => unawaited(
                  timeline
                      .call('timeline.applyTrackSizePreset', {'preset': id})
                      .catchError((_) => null),
                ),
              ),
          ];
          List<EcMenuEntry> addEntries() => [
            EcMenuItem(
              label: timeline.tr('timeline.addTrack.video'),
              icon: LucideIcons.video,
              enabled: addMode == FeatureMode.on,
              onSelected: () =>
                  unawaited(timeline.addTrack('video').catchError((_) {})),
            ),
            EcMenuItem(
              label: timeline.tr('timeline.addTrack.audio'),
              icon: LucideIcons.audioLines,
              enabled: addMode == FeatureMode.on,
              onSelected: () =>
                  unawaited(timeline.addTrack('audio').catchError((_) {})),
            ),
          ];
          final sizeIcon = _sizes
              .firstWhere((s) => s.$1 == preset, orElse: () => _sizes[1])
              .$3;
          Widget menuButton(
            String label,
            IconData icon,
            List<EcMenuEntry> Function() entries,
            EcAlign align,
          ) => Builder(
            builder: (anchor) => _SmallButton(
              label: label,
              icon: icon,
              onPressed: () => showEcMenu(
                context: anchor,
                anchor: ecAnchorRect(anchor),
                align: align,
                entries: entries(),
              ),
            ),
          );
          if (compact) {
            return Center(
              child: menuButton(
                timeline.tr('timeline.addTrack.label'),
                LucideIcons.plus,
                () => [
                  if (addMode != FeatureMode.hidden) ...addEntries(),
                  const EcMenuSeparator(),
                  EcMenuLabel(timeline.tr('timeline.trackSize.label')),
                  ...sizeEntries(),
                  if (deleteMode != FeatureMode.hidden) ...[
                    const EcMenuSeparator(),
                    EcMenuItem(
                      label: removeLabel,
                      icon: LucideIcons.minus,
                      enabled:
                          deleteMode == FeatureMode.on &&
                          removable.isNotEmpty &&
                          removable.length < tracks.length,
                      onSelected: remove,
                    ),
                  ],
                ],
                EcAlign.start,
              ),
            );
          }
          return Row(
            children: [
              menuButton(
                timeline.tr('timeline.trackSize.label'),
                sizeIcon,
                sizeEntries,
                EcAlign.start,
              ),
              const Spacer(),
              if (addMode != FeatureMode.hidden)
                menuButton(
                  timeline.tr('timeline.addTrack.label'),
                  LucideIcons.plus,
                  addEntries,
                  EcAlign.end,
                ),
              const SizedBox(width: 4),
              if (deleteMode != FeatureMode.hidden)
                _SmallButton(
                  label: removeLabel,
                  icon: LucideIcons.minus,
                  onPressed:
                      deleteMode == FeatureMode.on &&
                          removable.isNotEmpty &&
                          removable.length < tracks.length
                      ? remove
                      : null,
                ),
            ],
          );
        },
      ),
    );
  }
}

/// Every track's header, in its section, scrolled with it.
class TimelineTrackHeaders extends StatelessWidget {
  const TimelineTrackHeaders({super.key, required this.timeline});

  final TimelineServices timeline;

  @override
  Widget build(BuildContext context) {
    final compact = context.windowClass.isCompact;
    final c = context.ec.colors;
    return SignalBuilder(
      builder: (context) {
        final sections = timeline.viewport.sections.value;
        final engine = timeline.engine;
        final active = engine.activeTrackId.value;
        final selected = engine.selectedTrackIds.value.toSet();
        final counts = {
          for (final MapEntry(:key, :value)
              in engine.itemsByTrack.value.entries)
            key: value.length,
        };
        final first = sections.firstOrNull?.kind;
        final drag = timeline.session.trackDrag.value;
        return Stack(
          children: [
            for (final section in sections) ...[
              Positioned(
                top: section.top,
                left: 0,
                right: 0,
                height: section.height,
                child: ClipRect(
                  child: Stack(
                    children: [
                      for (final (index, row) in section.rows.indexed)
                        Positioned(
                          top:
                              row.top -
                              section.scrollY +
                              (drag != null &&
                                      drag.trackIds.contains(row.track.id)
                                  ? drag.offsetY
                                  : 0),
                          left: 0,
                          right: 0,
                          height: row.track.height,
                          child: Stack(
                            fit: StackFit.expand,
                            children: [
                              _TrackHeader(
                                timeline: timeline,
                                track: row.track,
                                active: active == row.track.id,
                                selected: selected.contains(row.track.id),
                                clips: counts[row.track.id] ?? 0,
                                compact: compact,
                                topDivider: index == 0 && section.kind == first,
                              ),
                              _ResizeHandle(
                                timeline: timeline,
                                track: row.track,
                                // Video grows upward, from its top edge;
                                // audio downward, from its bottom.
                                top: section.kind == TrackKind.video,
                              ),
                            ],
                          ),
                        ),
                      if (drag != null && drag.kind == section.kind)
                        Positioned(
                          top: _gapTop(section, drag.insertIndex) - 1,
                          left: 0,
                          right: 0,
                          height: 2,
                          child: _DropLine(color: c.primary),
                        ),
                    ],
                  ),
                ),
              ),
              if (section.kind == TrackKind.video && sections.length > 1)
                Positioned(
                  top: section.top + section.height,
                  left: 0,
                  right: 0,
                  height: TimelineMetrics.sectionDividerHeight,
                  child: SectionDivider(
                    viewport: timeline.viewport,
                    color: c.border,
                  ),
                ),
            ],
          ],
        );
      },
    );
  }
}

/// Where the gap [index] among [section]'s lanes is, in its pane.
double _gapTop(TrackSection section, int index) {
  final rows = section.rows;
  if (rows.isEmpty) return 0;
  final top = index >= rows.length
      ? rows.last.top + rows.last.track.height
      : rows[index.clamp(0, rows.length - 1)].top;
  return top - section.scrollY;
}

/// timeline.svelte's track drop indicator: `h-0.5 shadow-lg bg-primary`.
class _DropLine extends StatelessWidget {
  const _DropLine({required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) => IgnorePointer(
    child: DecoratedBox(
      decoration: BoxDecoration(color: color, boxShadow: EcTailwind.shadowLg),
    ),
  );
}

/// use-track-drag: a header dragged up or down moves its lanes' clips to
/// another gap in its section, or onto a new track in the section's zone.
abstract final class _HeaderDrag {
  static void start(TimelineServices t, Track track) {
    final kind = trackKindOf(track);
    if (kind == null) return;
    final section = t.viewport.sections.peek().where((s) => s.kind == kind);
    if (section.isEmpty) return;
    final lanes = [for (final row in section.first.rows) row.track.id];
    final selected = t.engine.selectedTrackIds.peek();
    final ids = selected.contains(track.id)
        ? [
            for (final id in lanes)
              if (selected.contains(id)) id,
          ]
        : [track.id];
    if (!selected.contains(track.id)) {
      unawaited(
        t
            .invoke('selection.selectTracks', [
              [track.id],
            ])
            .catchError((_) => null),
      );
    }
    t.session.trackDrag.value = TrackDrag(
      anchorId: track.id,
      trackIds: ids,
      kind: kind,
      offsetY: 0,
      insertIndex: lanes.indexOf(track.id),
    );
  }

  static void update(TimelineServices t, double offsetY) {
    final drag = t.session.trackDrag.peek();
    if (drag == null) return;
    final section = t.viewport.sections.peek().where(
      (s) => s.kind == drag.kind,
    );
    if (section.isEmpty) return;
    final rows = section.first.rows;
    final anchor = rows.indexWhere((r) => r.track.id == drag.anchorId);
    if (anchor < 0) return;
    // The anchor's middle, moved, against each gap between lanes.
    final center = rows[anchor].top + rows[anchor].track.height / 2 + offsetY;
    var best = 0;
    var distance = double.infinity;
    for (var i = 0; i <= rows.length; i++) {
      final gap = i == rows.length
          ? rows.last.top + rows.last.track.height
          : rows[i].top;
      if ((center - gap).abs() < distance) {
        distance = (center - gap).abs();
        best = i;
      }
    }
    t.session.trackDrag.value = TrackDrag(
      anchorId: drag.anchorId,
      trackIds: drag.trackIds,
      kind: drag.kind,
      offsetY: offsetY,
      insertIndex: best,
    );
  }

  static Future<void> end(TimelineServices t) async {
    final drag = t.session.trackDrag.peek();
    if (drag == null) return;
    final section = t.viewport.sections.peek().where(
      (s) => s.kind == drag.kind,
    );
    var createNew = false;
    if (section.isNotEmpty) {
      final s = section.first;
      final anchor = s.rows.where((r) => r.track.id == drag.anchorId);
      if (anchor.isNotEmpty) {
        final center =
            anchor.first.top + anchor.first.track.height / 2 + drag.offsetY;
        // The new-track zone: above the video lanes, below the audio ones.
        createNew = drag.kind == TrackKind.video
            ? center < s.zoneHeight
            : center > s.contentHeight - s.zoneHeight;
      }
    }
    try {
      if (drag.offsetY.abs() > TimelineMetrics.dragThreshold) {
        await t.moveTrackContents(
          drag.anchorId,
          selectedTrackIds: drag.trackIds,
          insertIndex: drag.insertIndex,
          createNew: createNew,
        );
      }
    } finally {
      t.session.trackDrag.value = null;
    }
  }
}

/// track-row-frame's resize handle: a 6px band at the row's edge (wider on
/// touch); Alt resizes every track; a double click returns to the preset.
class _ResizeHandle extends StatelessWidget {
  const _ResizeHandle({
    required this.timeline,
    required this.track,
    required this.top,
  });

  final TimelineServices timeline;
  final Track track;
  final bool top;

  @override
  Widget build(BuildContext context) {
    final touch = context.density.isTouch;
    final viewport = timeline.viewport;
    // The row rebuilds at each new height; what the drag began with lives
    // with the viewport.
    void set(double height) {
      final resizing = viewport.resizing;
      if (resizing == null) return;
      final next = height
          .clamp(TimelineMetrics.minTrackHeight, TimelineMetrics.maxTrackHeight)
          .roundToDouble();
      viewport.heightOverrides.value = resizing.all
          ? {
              for (final lane in viewport.lanes.peek())
                if (trackKindOf(lane) != null) lane.id: next,
            }
          : {track.id: next};
    }

    void finish() {
      final resizing = viewport.resizing;
      viewport.resizing = null;
      final height = viewport.heightOverrides.peek()[track.id];
      if (resizing == null || height == null || height == resizing.start) {
        viewport.heightOverrides.value = const {};
        return;
      }
      unawaited(
        timeline
            .setTrackHeight(track.id, height, all: resizing.all)
            .catchError((_) {})
            .whenComplete(() => viewport.heightOverrides.value = const {}),
      );
    }

    return Positioned(
      left: 0,
      right: 0,
      top: top ? 0 : null,
      bottom: top ? null : 0,
      height: touch ? 16 : 6,
      child: Semantics(
        label: timeline.tr('timeline.trackRow.resizeTrackHeight'),
        child: MouseRegion(
          cursor: SystemMouseCursors.resizeRow,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onVerticalDragStart: (_) {
              viewport.resizing = (
                start: track.height,
                all: HardwareKeyboard.instance.isAltPressed,
              );
              set(track.height);
            },
            onVerticalDragUpdate: (details) {
              final current =
                  viewport.heightOverrides.peek()[track.id] ?? track.height;
              set(current + (top ? -details.delta.dy : details.delta.dy));
            },
            onVerticalDragEnd: (_) => finish(),
            onVerticalDragCancel: finish,
            onDoubleTap: () => unawaited(
              timeline
                  .resetTrackHeights(
                    track.id,
                    all: HardwareKeyboard.instance.isAltPressed,
                  )
                  .catchError((_) {}),
            ),
          ),
        ),
      ),
    );
  }
}

/// track-row-frame's `TrackSectionDivider`: a hairline with a light edge
/// under it, dragged to share the height between video and audio.
class SectionDivider extends StatelessWidget {
  const SectionDivider({
    super.key,
    required this.viewport,
    required this.color,
  });

  final TimelineViewport viewport;
  final Color color;

  @override
  Widget build(BuildContext context) => MouseRegion(
    cursor: SystemMouseCursors.resizeRow,
    child: GestureDetector(
      behavior: HitTestBehavior.opaque,
      onVerticalDragUpdate: (details) {
        final bounds = viewport.sectionBounds.peek();
        final current = viewport.divider.peek() ?? bounds.videoPane;
        viewport.divider.value = (current + details.delta.dy).clamp(
          bounds.minDivider,
          bounds.maxDivider,
        );
      },
      child: Semantics(
        label: context.t('timeline.trackRow.resizeSections'),
        child: Center(
          child: Container(
            height: 1,
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.8),
              boxShadow: const [
                BoxShadow(color: Color(0x26FFFFFF), offset: Offset(0, 1)),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class _TrackHeader extends StatelessWidget {
  const _TrackHeader({
    required this.timeline,
    required this.track,
    required this.active,
    required this.selected,
    required this.clips,
    required this.compact,
    required this.topDivider,
  });

  final TimelineServices timeline;
  final Track track;
  final bool active;
  final bool selected;
  final int clips;
  final bool compact;
  final bool topDivider;

  void _select() {
    final keyboard = HardwareKeyboard.instance;
    final engine = timeline.engine;
    final activeId = engine.activeTrackId.peek();
    if (keyboard.isShiftPressed && activeId != null) {
      final lanes = timeline.viewport.lanes.peek();
      final a = lanes.indexWhere((t) => t.id == activeId);
      final b = lanes.indexWhere((t) => t.id == track.id);
      if (a >= 0 && b >= 0) {
        final (lo, hi) = a < b ? (a, b) : (b, a);
        _fire('selection.selectTracks', [
          [for (final t in lanes.sublist(lo, hi + 1)) t.id],
        ]);
        return;
      }
    }
    if (keyboard.isMetaPressed || keyboard.isControlPressed) {
      _fire('selection.toggleTrackSelection', [track.id]);
      return;
    }
    _fire('selection.setActiveTrack', [track.id]);
  }

  void _fire(String action, [List<Object?> args = const []]) =>
      unawaited(timeline.invoke(action, args).catchError((_) => null));

  void _toggle(String toggle) =>
      unawaited(timeline.toggleTrack(track.id, toggle).catchError((_) {}));

  void _menu(BuildContext context, Offset global) {
    final overlay =
        Navigator.of(context).overlay!.context.findRenderObject()! as RenderBox;
    final local = overlay.globalToLocal(global);
    unawaited(
      showEcMenu(
        context: context,
        anchor: Rect.fromLTWH(local.dx, local.dy, 0, 0),
        entries: trackMenu(timeline, context.editor, track, toggles: compact),
        kind: EcMenuKind.context,
        side: EcSide.right,
        align: EcAlign.start,
        sideOffset: 2,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final disabled = isTrackDisabled(track);
    final ink = disabled ? c.mutedForeground : c.foreground;
    final touch = context.density.isTouch;
    final syncLock = track.syncLock;
    return Semantics(
      container: true,
      selected: selected || active,
      label:
          '${track.name}, ${timeline.tr('timeline.trackHeader.clipCount', count: clips)}'
          '${track.locked ? ', locked' : ''}${disabled ? ', disabled' : ''}',
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onSecondaryTapUp: (d) => _menu(context, d.globalPosition),
        onVerticalDragStart: touch || track.locked
            ? null
            : (_) => _HeaderDrag.start(timeline, track),
        onVerticalDragUpdate: touch
            ? null
            : (d) => _HeaderDrag.update(
                timeline,
                (timeline.session.trackDrag.peek()?.offsetY ?? 0) + d.delta.dy,
              ),
        onVerticalDragEnd: touch
            ? null
            : (_) => unawaited(_HeaderDrag.end(timeline).catchError((_) {})),
        onVerticalDragCancel: touch
            ? null
            : () => timeline.session.trackDrag.value = null,
        // On touch a hold picks the header up; let go without moving and
        // it's the menu instead.
        onLongPressStart: touch
            ? (d) {
                HapticFeedback.mediumImpact();
                if (!track.locked) _HeaderDrag.start(timeline, track);
              }
            : null,
        onLongPressMoveUpdate: touch
            ? (d) => _HeaderDrag.update(timeline, d.offsetFromOrigin.dy)
            : null,
        onLongPressEnd: touch
            ? (d) {
                final drag = timeline.session.trackDrag.peek();
                if (drag == null ||
                    drag.offsetY.abs() <= TimelineMetrics.dragThreshold) {
                  timeline.session.trackDrag.value = null;
                  _menu(context, d.globalPosition);
                } else {
                  unawaited(_HeaderDrag.end(timeline).catchError((_) {}));
                }
              }
            : null,
        child: EcPressable(
          onPressed: _select,
          sink: false,
          button: false,
          builder: (context, interaction) => SignalBuilder(
            builder: (context) {
              final hovered = interaction.hovered.value;
              final background = selected
                  ? c.primary.withValues(alpha: 0.1)
                  : disabled
                  ? c.muted.withValues(alpha: hovered ? 0.4 : 0.3)
                  : hovered
                  ? c.secondary.withValues(alpha: 0.5)
                  : const Color(0x00000000);
              return AnimatedContainer(
                duration: EcMotion.of(context, EcTailwind.transitionDuration),
                curve: EcTailwind.transitionCurve,
                decoration: BoxDecoration(
                  color: background,
                  border: Border(
                    left: BorderSide(
                      width: 3,
                      color: active ? c.primary : const Color(0x00000000),
                    ),
                  ),
                ),
                foregroundDecoration: BoxDecoration(
                  border: Border(
                    top: topDivider
                        ? BorderSide(color: c.border)
                        : BorderSide.none,
                    bottom: BorderSide(color: c.border),
                  ),
                ),
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: compact
                    ? _compactBody(c, ink, disabled)
                    : _body(context, c, ink, disabled, syncLock),
              );
            },
          ),
        ),
      ),
    );
  }

  Widget _body(
    BuildContext context,
    EcColors c,
    Color ink,
    bool disabled,
    bool syncLock,
  ) {
    final features = timeline.customization.features.peek();
    final closeGaps = features.mode('track.close-gaps', track: track);
    final size = context.density.isTouch
        ? 28.0
        : TimelineMetrics.toolbarButtonSize;
    Widget toggle(String label, IconData icon, Color color, VoidCallback? on) =>
        _SmallButton(
          label: label,
          icon: icon,
          size: size,
          color: color,
          hover: c.secondary,
          radius: 4,
          onPressed: on,
        );
    final dim = ink.withValues(alpha: ink.a * 0.7);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // `flex h-6 … border-b border-border/60`
        Container(
          height: context.density.isTouch ? 32 : 24,
          decoration: BoxDecoration(
            border: Border(
              bottom: BorderSide(color: c.border.withValues(alpha: 0.6)),
            ),
          ),
          child: Row(
            children: [
              SizedBox(
                width: 16,
                height: 20,
                child: Icon(
                  LucideIcons.gripVertical,
                  size: 14,
                  color: c.mutedForeground,
                ),
              ),
              const SizedBox(width: 2),
              toggle(
                disabled
                    ? timeline.tr('timeline.trackHeader.enableTrack')
                    : timeline.tr('timeline.trackHeader.disableTrack'),
                disabled ? LucideIcons.powerOff : LucideIcons.power,
                disabled ? c.primary : dim,
                () => _toggle('disabled'),
              ),
              const SizedBox(width: 2),
              toggle(
                track.solo
                    ? timeline.tr('timeline.trackHeader.unsoloTrack')
                    : timeline.tr('timeline.trackHeader.soloTrack'),
                LucideIcons.radio,
                track.solo ? c.primary : ink,
                () => _toggle('solo'),
              ),
              const SizedBox(width: 2),
              toggle(
                track.locked
                    ? timeline.tr('timeline.trackHeader.unlockTrack')
                    : timeline.tr('timeline.trackHeader.lockTrack'),
                LucideIcons.lock,
                track.locked ? c.primary : dim,
                () => _toggle('lock'),
              ),
              const SizedBox(width: 2),
              toggle(
                syncLock
                    ? timeline.tr('timeline.trackHeader.disableSyncLock')
                    : timeline.tr('timeline.trackHeader.enableSyncLock'),
                LucideIcons.link2,
                syncLock ? c.primary : dim,
                () => _toggle('syncLock'),
              ),
              const SizedBox(width: 2),
              if (closeGaps != FeatureMode.hidden)
                toggle(
                  timeline.tr('timeline.trackHeader.closeAllGaps'),
                  LucideIcons.foldHorizontal,
                  ink,
                  closeGaps == FeatureMode.on
                      ? () => _fire('timeline.closeAllGapsOnTrack', [track.id])
                      : null,
                ),
            ],
          ),
        ),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Row(
              children: [
                Flexible(
                  child: Text(
                    track.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: ecText(
                      EcTailwind.textXs.size,
                      weight: 600,
                      mono: true,
                      height: 1,
                      color: ink,
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    timeline.tr('timeline.trackHeader.clipCount', count: clips),
                    maxLines: 1,
                    overflow: TextOverflow.clip,
                    style: ecText(10, height: 1, color: c.mutedForeground),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _compactBody(EcColors c, Color ink, bool disabled) => Column(
    mainAxisAlignment: MainAxisAlignment.center,
    children: [
      Text(
        track.name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: ecText(
          EcTailwind.textXs.size,
          weight: 600,
          mono: true,
          height: 1,
          color: ink,
        ),
      ),
      const SizedBox(height: 6),
      Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          if (disabled) Icon(LucideIcons.powerOff, size: 12, color: c.primary),
          if (track.solo) Icon(LucideIcons.radio, size: 12, color: c.primary),
          if (track.locked) Icon(LucideIcons.lock, size: 12, color: c.primary),
        ],
      ),
    ],
  );
}

/// The thin overview under the tracks (timeline-navigator.svelte): the
/// visible window as a thumb, dragged to scroll or by its ends to zoom.
class TimelineNavigator extends StatelessWidget {
  const TimelineNavigator({super.key, required this.timeline});

  final TimelineServices timeline;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final viewport = timeline.viewport;
    return Container(
      height: TimelineMetrics.navigatorHeight,
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: c.background.withValues(alpha: 0.8),
        border: Border(top: BorderSide(color: c.border)),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final trackWidth = constraints.maxWidth;
          return SignalBuilder(
            builder: (context) {
              final total = viewport.contentWidth.value;
              final view = viewport.width.value;
              final scroll = viewport.scrollX.value;
              final ratio = total <= 0 ? 1.0 : (view / total).clamp(0.0, 1.0);
              // No width at all on the first frame.
              final thumbWidth = (trackWidth * ratio).clamp(
                trackWidth < 24 ? trackWidth : 24.0,
                trackWidth,
              );
              final maxScroll = viewport.maxScrollX.value;
              final left = maxScroll <= 0
                  ? 0.0
                  : (scroll / maxScroll) * (trackWidth - thumbWidth);
              void scrollTo(double x) {
                final usable = trackWidth - thumbWidth;
                if (usable <= 0) return;
                viewport.scrollTo((x / usable).clamp(0.0, 1.0) * maxScroll);
              }

              return GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTapUp: (d) => scrollTo(d.localPosition.dx - thumbWidth / 2),
                onHorizontalDragUpdate: (d) => scrollTo(left + d.delta.dx),
                child: Stack(
                  children: [
                    Positioned.fill(
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: c.secondary.withValues(alpha: 0.7),
                          borderRadius: BorderRadius.circular(2),
                        ),
                      ),
                    ),
                    Positioned(
                      left: left,
                      top: 0,
                      bottom: 0,
                      width: thumbWidth,
                      child: _NavigatorThumb(
                        color: c.mutedForeground,
                        dot: c.background,
                      ),
                    ),
                  ],
                ),
              );
            },
          );
        },
      ),
    );
  }
}

class _NavigatorThumb extends StatelessWidget {
  const _NavigatorThumb({required this.color, required this.dot});

  final Color color;
  final Color dot;

  @override
  Widget build(BuildContext context) => MouseRegion(
    cursor: SystemMouseCursors.grab,
    child: DecoratedBox(
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.55),
        borderRadius: BorderRadius.circular(2),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          SizedBox(
            width: 12,
            child: Center(child: _dot(dot.withValues(alpha: 0.9), 6, 6)),
          ),
          Flexible(child: _dot(dot.withValues(alpha: 0.2), 32, 8)),
          SizedBox(
            width: 12,
            child: Center(child: _dot(dot.withValues(alpha: 0.9), 6, 6)),
          ),
        ],
      ),
    ),
  );

  static Widget _dot(Color color, double width, double height) => Container(
    width: width,
    height: height,
    decoration: BoxDecoration(
      color: color,
      borderRadius: BorderRadius.circular(999),
    ),
  );
}
