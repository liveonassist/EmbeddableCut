// SPDX-License-Identifier: MIT
//
// ui/src/features/keyframes/components/keyframe-toggle.svelte: the diamond
// beside an animatable property. Hollow adds a keyframe at the playhead,
// filled removes it; faint amber means the property is animated elsewhere;
// struck out where a transition owns the frame.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../editor_scope.dart';
import '../../../models/timeline.dart';
import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import 'inspector_widgets.dart';

/// Where the playhead is for one property of the given items.
@immutable
class KeyframeToggleState {
  const KeyframeToggleState({
    required this.relativeFrame,
    required this.hasKeyframe,
    required this.hasAnyKeyframes,
    required this.outsideBounds,
    this.blockedMessage,
  });

  /// The playhead from the first item's start.
  final int relativeFrame;

  /// Every item has a keyframe at the playhead.
  final bool hasKeyframe;

  /// Some item animates the property somewhere.
  final bool hasAnyKeyframes;
  final bool outsideBounds;

  /// Why a transition blocks the frame, when it does.
  final String? blockedMessage;

  bool get blocked => blockedMessage != null;

  /// The web's `buildTargetStates`, over the mirror's keyframes and the
  /// transition-blocked ranges the page sends.
  static KeyframeToggleState of({
    required List<String> itemIds,
    required Map<String, TimelineItem> items,
    required Map<String, ItemKeyframes?> keyframes,
    required Json? blockedRanges,
    required String property,
    required int frame,
  }) {
    var hasKeyframe = itemIds.isNotEmpty;
    var hasAny = false;
    var outside = itemIds.isEmpty;
    String? blocked;
    int? firstRelative;
    for (final id in itemIds) {
      final item = items[id];
      if (item == null) {
        outside = true;
        hasKeyframe = false;
        continue;
      }
      final relative = frame - item.from;
      firstRelative ??= relative;
      if (relative < 0 || relative >= item.durationInFrames) outside = true;
      final lane = keyframes[id]?.properties.firstWhere(
        (entry) => entry['property'] == property,
        orElse: () => const {},
      );
      final frames = [
        for (final keyframe
            in (lane?['keyframes'] as List?)?.whereType<Map>() ?? const <Map>[])
          (keyframe['frame'] as num?)?.round(),
      ];
      if (frames.isNotEmpty) hasAny = true;
      if (!frames.contains(relative)) hasKeyframe = false;
      if (blocked == null) {
        for (final range in blockedRanges?.objects(id) ?? const <Json>[]) {
          final start = range.integer('start') ?? 0;
          final end = range.integer('end') ?? 0;
          if (relative >= start && relative < end) {
            blocked = range.string('message');
            break;
          }
        }
      }
    }
    return KeyframeToggleState(
      relativeFrame: firstRelative ?? 0,
      hasKeyframe: hasKeyframe,
      hasAnyKeyframes: hasAny,
      outsideBounds: outside,
      blockedMessage: blocked,
    );
  }
}

class KeyframeToggle extends StatelessWidget {
  const KeyframeToggle({
    super.key,
    required this.itemIds,
    required this.property,
    required this.value,
    this.values,
    this.disabled = false,
  });

  final List<String> itemIds;
  final String property;

  /// What a new keyframe holds, unless [values] names the item's own.
  final double value;
  final Map<String, double>? values;
  final bool disabled;

  @override
  Widget build(BuildContext context) {
    final inspector = context.services<InspectorService>();
    final engine = context.engine;
    return SignalBuilder(
      builder: (context) {
        // The selection's own signals, so another clip changing doesn't
        // reach this diamond; the whole mirror only for a clip outside it
        // (a video's linked audio).
        final selected = {
          for (final item in inspector.selectedItems.value) item.id: item,
        };
        final inSelection = itemIds.every(selected.containsKey);
        final keyframes = inSelection
            ? inspector.selectedKeyframes.value
            : engine.keyframes.value;
        final state = KeyframeToggleState.of(
          itemIds: itemIds,
          items: inSelection ? selected : engine.items.value,
          keyframes: {for (final id in itemIds) id: keyframes[id]},
          blockedRanges: inspector.model('keyframes').value,
          property: property,
          frame: inspector.frame.value,
        );
        final off = disabled || state.blocked || state.outsideBounds;
        final c = context.ec.colors;
        final amber = InspectorPalette.amber500;
        final color = state.blocked
            ? c.mutedForeground.withValues(alpha: 0.5)
            : state.hasKeyframe
            ? amber
            : state.hasAnyKeyframes
            ? amber.withValues(alpha: 0.5)
            : c.mutedForeground;
        final frameParam = {'frame': state.relativeFrame};
        final tooltip = state.blocked
            ? state.blockedMessage!
            : state.outsideBounds
            ? context.tr(
                'timeline.keyframeEditor.playheadIsOutsideClipBounds',
                'Playhead is outside clip bounds',
              )
            : state.hasKeyframe
            ? context.tr(
                'timeline.keyframeEditor.removeKeyframeAtFrame',
                'Remove keyframe at frame {{frame}}',
                frameParam,
              )
            : context.tr(
                'timeline.keyframeEditor.addKeyframeAtFrame',
                'Add keyframe at frame {{frame}}',
                frameParam,
              );
        final label = state.blocked
            ? context.tr(
                'timeline.keyframeEditor.keyframesBlockedTransition',
                'Keyframes blocked (transition region)',
              )
            : state.outsideBounds
            ? context.tr(
                'timeline.keyframeEditor.playheadOutsideClipBounds',
                'Playhead outside clip bounds',
              )
            : state.hasKeyframe
            ? context.tr(
                'timeline.keyframeEditor.removeKeyframe',
                'Remove keyframe',
              )
            : context.tr('timeline.keyframeEditor.addKeyframe', 'Add keyframe');
        return EcTooltip(
          message: tooltip,
          side: EcSide.top,
          maxWidth: 200,
          child: EcDisabled(
            disabled: off,
            child: EcPressable(
              sink: false,
              semanticLabel: label,
              toggled: state.hasKeyframe,
              borderRadius: BorderRadius.circular(context.ec.radii.sm),
              onPressed: off
                  ? null
                  : () => fireAndForget(
                      inspector.commit('keyframe.toggle', {
                        'itemIds': itemIds,
                        'property': property,
                        'value': value,
                        'values': ?values,
                      }),
                    ),
              builder: (context, interaction) => SignalBuilder(
                builder: (context) => AnimatedContainer(
                  duration: EcMotion.of(context, EcMotion.colors),
                  width: 20,
                  height: 20,
                  decoration: BoxDecoration(
                    color: interaction.hovered.value
                        ? c.accent
                        : c.accent.withValues(alpha: 0),
                    borderRadius: BorderRadius.circular(context.ec.radii.sm),
                  ),
                  alignment: Alignment.center,
                  child: KeyframeDiamond(
                    color: color,
                    filled: state.hasKeyframe && !state.blocked,
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Lucide's `diamond` at 12px, filled with `fill-current` when [filled].
class KeyframeDiamond extends StatelessWidget {
  const KeyframeDiamond({
    super.key,
    required this.color,
    this.filled = false,
    this.size = 12,
  });

  final Color color;
  final bool filled;
  final double size;

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: size,
    child: Stack(
      alignment: Alignment.center,
      children: [
        if (filled)
          CustomPaint(size: Size.square(size), painter: _DiamondFill(color)),
        Icon(LucideIcons.diamond, size: size, color: color),
      ],
    ),
  );
}

class _DiamondFill extends CustomPainter {
  const _DiamondFill(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    // Lucide's diamond: corners at 2 and 22 of 24, rounded by 2.41.
    final s = size.width / 24;
    final path = Path()
      ..moveTo(12 * s, 2.4 * s)
      ..lineTo(21.6 * s, 12 * s)
      ..lineTo(12 * s, 21.6 * s)
      ..lineTo(2.4 * s, 12 * s)
      ..close();
    canvas.drawPath(
      path,
      Paint()
        ..color = color
        ..strokeJoin = StrokeJoin.round
        ..style = PaintingStyle.fill,
    );
  }

  @override
  bool shouldRepaint(_DiamondFill old) => old.color != color;
}
