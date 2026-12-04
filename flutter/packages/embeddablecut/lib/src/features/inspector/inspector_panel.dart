// SPDX-License-Identifier: MIT
//
// properties-sidebar/index.svelte: the transition's panel when one is
// selected, the marker's when a marker is, the clips' tabs when clips are,
// and the canvas otherwise. A 320px sidebar on a desktop, a side pane on a
// tablet or an unfolded phone, the dock above the tool bar on a phone; the
// header names what's selected except in the dock, whose own header names
// the panel.

import 'package:flutter/material.dart';
import 'package:get_it/get_it.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../engine/engine_host.dart';
import '../../models/timeline.dart';
import '../../widgets/kit.dart';
import 'inspector_service.dart';
import 'panels/canvas_panel.dart';
import 'panels/clip_panel.dart';
import 'panels/feature_gate.dart';
import 'panels/marker_panel.dart';
import 'panels/transition_panel.dart';
import 'widgets/inspector_widgets.dart';

/// The properties of what's selected, or the canvas when nothing is: the
/// web's properties sidebar. Scrolls itself; the shell gives it a box.
class InspectorPanel extends StatelessWidget {
  const InspectorPanel({super.key});

  @override
  Widget build(BuildContext context) {
    final engine = context.engine;
    // The phone's dock (and a tabletop fold's) titles the panel itself.
    final docked =
        context.windowClass.isCompact ||
        context.fold?.posture == FoldPosture.tabletop;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (!docked) const InspectorHeader(),
        Expanded(
          child: EcScrollArea(
            padding: EdgeInsets.fromLTRB(
              12,
              12,
              12,
              12 + (docked ? MediaQuery.viewInsetsOf(context).bottom : 0),
            ),
            child: SignalBuilder(
              builder: (context) {
                if (engine.selectedTransitionId.value != null) {
                  return const TransitionPanel();
                }
                if (engine.selectedMarkerId.value != null) {
                  return const MarkerPanel();
                }
                final ids = engine.selectedItemIds.value;
                if (ids.isNotEmpty) {
                  // A new selection replaces the inspector outright, as the
                  // web's keyed panel does: folds and drafts start fresh.
                  return ClipPanel(key: ValueKey(ids.join('\u001f')));
                }
                return const FeatureGate(
                  id: 'inspector.canvas',
                  child: CanvasPanel(),
                );
              },
            ),
          ),
        ),
      ],
    );
  }
}

/// `PROPERTIES - <clip>`: the sidebar's header, `h-9 px-3 border-b`.
class InspectorHeader extends StatelessWidget {
  const InspectorHeader({super.key});

  @override
  Widget build(BuildContext context) {
    final inspector = context.services<InspectorService>();
    final engine = context.engine;
    final c = context.ec.colors;
    return Container(
      height: 36,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.border)),
      ),
      child: SignalBuilder(
        builder: (context) {
          final clipHeader =
              engine.selectedTransitionId.value == null &&
                  engine.selectedMarkerId.value == null
              ? headerOf(
                  inspector.selectedItems.value,
                  (count) => context.tr(
                    'editor.propertiesSidebar.clipsSelected',
                    '{{count}} clips selected',
                    const {},
                    count,
                  ),
                )
              : null;
          final style = ecText(
            12,
            weight: 600,
            height: 16 / 12,
            color: c.mutedForeground,
          );
          return Row(
            spacing: 4,
            children: [
              Icon(LucideIcons.settings2, size: 12, color: c.mutedForeground),
              Text(
                context
                    .tr('editor.propertiesSidebar.title', 'Properties')
                    .toUpperCase(),
                style: style.copyWith(
                  letterSpacing: EcTailwind.trackingWide * 12,
                ),
              ),
              if (clipHeader != null) ...[
                Text(' - ', style: style),
                Expanded(
                  child: EcTooltip(
                    message: clipHeader.$2,
                    child: Text(
                      clipHeader.$1,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: style,
                    ),
                  ),
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}

/// The header's text and title for [items] (`getClipHeader`): one logical
/// clip (a video and its linked audio are one) shows its label, preferring
/// the picture's; more show a count.
(String, String)? headerOf(
  List<TimelineItem> items,
  String Function(int count) countLabel,
) {
  final groups =
      <String, ({String? display, List<String> labels, bool audioOnly})>{};
  for (final item in items) {
    final key = item.linkedGroupId ?? item.id;
    final label = item.label.trim().isEmpty ? null : item.label.trim();
    final existing = groups[key];
    if (existing == null) {
      groups[key] = (
        display: label,
        labels: [?label],
        audioOnly: item.type == ItemType.audio,
      );
      continue;
    }
    var display = existing.display;
    if (label != null) {
      existing.labels.add(label);
      if (display == null ||
          (existing.audioOnly && item.type != ItemType.audio)) {
        display = label;
      }
    }
    groups[key] = (
      display: display,
      labels: existing.labels,
      audioOnly: existing.audioOnly && item.type == ItemType.audio,
    );
  }
  if (groups.isEmpty) return null;
  String titleOf(({String? display, List<String> labels, bool audioOnly}) g) =>
      g.labels.toSet().join(', ');
  final values = groups.values.toList();
  if (values.length == 1 && values.first.display != null) {
    final group = values.first;
    final title = titleOf(group);
    return (group.display!, title.isEmpty ? group.display! : title);
  }
  final fallback = countLabel(values.length);
  final titles = [
    for (final group in values)
      ?(titleOf(group).isEmpty ? group.display : titleOf(group)),
  ].where((t) => t.isNotEmpty).join(', ');
  return (fallback, titles.isEmpty ? fallback : titles);
}

/// Registers the inspector's services in an editor's container.
void registerInspector(GetIt services) {
  final host = services<EngineHost>();
  services.registerSingleton(
    InspectorService(EngineInspectorBackend(host), host.state),
    dispose: (inspector) => inspector.dispose(),
  );
}
