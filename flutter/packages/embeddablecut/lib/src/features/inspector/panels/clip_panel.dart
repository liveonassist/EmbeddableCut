// SPDX-License-Identifier: MIT
//
// properties-sidebar/clip-panel/index.svelte: the selected clips' tabs (the
// web's Edit workspace order: Video, Audio, Effects, Animation), each shown
// only when the selection has something it applies to and the host hasn't
// hidden it, and each drawing its body only while active. A host's
// inspector sections follow for a single clip.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../editor_scope.dart';
import '../../../host/customization.dart';
import '../../../models/timeline.dart';
import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../sections/audio_section.dart';
import '../sections/effects_section.dart';
import '../sections/shape_section.dart';
import '../sections/text_section.dart';
import '../sections/transform_section.dart';
import '../sections/video_section.dart';
import '../widgets/inspector_widgets.dart';
import 'animation_tab.dart';

/// What the selection holds, as `computeItemTypeInfo` reads it.
@immutable
class SelectionKinds {
  SelectionKinds(List<TimelineItem> items)
    : types = {for (final item in items) item.type},
      count = items.length;

  final Set<ItemType> types;
  final int count;

  bool get hasVisual =>
      types.any((type) => type != ItemType.audio && type != ItemType.unknown);
  bool get hasAudio =>
      types.contains(ItemType.video) || types.contains(ItemType.audio);
  bool get hasText => types.contains(ItemType.text);
  bool get hasLayout => types.any(
    (type) => type != ItemType.audio && type != ItemType.adjustment,
  );
  bool get hasEffectTargets => types.any(
    (type) => type != ItemType.audio && type != ItemType.controller,
  );
  bool get onlyText => count > 0 && types.length == 1 && hasText;
  bool get onlyShape =>
      count > 0 && types.length == 1 && types.contains(ItemType.shape);
  bool get onlyController =>
      count > 0 && types.length == 1 && types.contains(ItemType.controller);
  bool get hasAdjustment => types.contains(ItemType.adjustment);

  /// The tabs it has, in the Edit workspace's order.
  List<ClipTab> get tabs => [
    if (hasLayout) ClipTab.video,
    if (hasAudio) ClipTab.audio,
    if (hasEffectTargets) ClipTab.effects,
    if (hasVisual) ClipTab.motion,
  ];

  @override
  bool operator ==(Object other) =>
      other is SelectionKinds &&
      other.count == count &&
      other.types.length == types.length &&
      other.types.containsAll(types);

  @override
  int get hashCode => Object.hash(count, Object.hashAllUnordered(types));
}

const _tabFeature = {
  ClipTab.video: 'inspector.video',
  ClipTab.audio: 'inspector.audio',
  ClipTab.effects: 'inspector.effects',
  ClipTab.motion: 'inspector.animation',
};

class ClipPanel extends StatefulWidget {
  const ClipPanel({super.key});

  @override
  State<ClipPanel> createState() => _ClipPanelState();
}

class _ClipPanelState extends State<ClipPanel> {
  late final InspectorService _inspector = context.services<InspectorService>();
  late final _kinds = computed(
    () => SelectionKinds(_inspector.selectedItems.value),
  );

  /// Which sections of the Video tab have something to show, so the tab
  /// rebuilds when one comes or goes, not when a value in one changes.
  late final _videoSections = computed(() {
    bool has(String section) => _inspector.model(section).value != null;
    final transform = _inspector.model('transform').value;
    final video = _inspector.model('video').value;
    final kinds = _kinds.value;
    return (
      transform: transform != null,
      playback: video != null,
      composite: (transform?.strings('paintableItemIds').isNotEmpty ?? false),
      cornerPin: has('cornerPin'),
      text: has('text'),
      textStyle: has('text') && kinds.onlyText,
      shape: has('shape'),
      gif: has('gif'),
    );
  });

  @override
  Widget build(BuildContext context) {
    final features = context.services<EditorCustomization>().features;
    return SignalBuilder(
      builder: (context) {
        final kinds = _kinds.value;
        final items = untracked(() => _inspector.selectedItems.value);
        final modes = {
          for (final tab in ClipTab.values)
            tab: features.value.mode(_tabFeature[tab]!, items: items),
        };
        final tabs = [
          for (final tab in kinds.tabs)
            if (modes[tab] != FeatureMode.hidden) tab,
        ];
        if (tabs.isEmpty) return const SizedBox.shrink();
        final active = tabs.contains(_inspector.clipTab.value)
            ? _inspector.clipTab.value
            : tabs.first;
        final locked = modes[active] == FeatureMode.locked;
        Widget body = switch (active) {
          ClipTab.video => _VideoTab(sections: _videoSections),
          ClipTab.audio => const AudioSection(),
          ClipTab.effects => _EffectsTab(kinds: kinds),
          ClipTab.motion => const AnimationTab(),
        };
        if (locked) {
          body = IgnorePointer(child: Opacity(opacity: 0.5, child: body));
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            ClipTabs(
              tabs: [
                for (final tab in tabs) (tab, _tabMeta(context, tab, kinds)),
              ],
              active: active,
              onChanged: (tab) => _inspector.clipTab.value = tab,
            ),
            const SizedBox(height: 12),
            body,
            if (items.length == 1) InspectorContributions(item: items.single),
          ],
        );
      },
    );
  }

  (String, IconData) _tabMeta(
    BuildContext context,
    ClipTab tab,
    SelectionKinds kinds,
  ) {
    String t(String key, String fallback) =>
        context.tr('editor.clipPanel.$key', fallback);
    return switch (tab) {
      ClipTab.video when kinds.onlyText => (
        t('tabText', 'Text'),
        LucideIcons.type,
      ),
      ClipTab.video when kinds.onlyShape => (
        t('tabShape', 'Shape'),
        LucideIcons.shapes,
      ),
      ClipTab.video when kinds.onlyController => (
        t('tabController', 'Null Object'),
        LucideIcons.crosshair,
      ),
      ClipTab.video => (t('tabVideo', 'Video'), LucideIcons.film),
      ClipTab.audio => (t('tabAudio', 'Audio'), LucideIcons.volume2),
      ClipTab.effects => (t('tabEffects', 'Effects'), LucideIcons.sparkles),
      ClipTab.motion => (
        t('tabAnimation', 'Animation'),
        LucideIcons.wandSparkles,
      ),
    };
  }
}

/// `TabsList class="grid h-8 w-full"`, triggers `text-xs gap-1 px-2` with
/// `h-3 w-3` icons: the kit's tabs at the inspector's size.
class ClipTabs extends StatelessWidget {
  const ClipTabs({
    super.key,
    required this.tabs,
    required this.active,
    required this.onChanged,
  });

  final List<(ClipTab, (String, IconData))> tabs;
  final ClipTab active;
  final ValueChanged<ClipTab> onChanged;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final radius = BorderRadius.circular(ec.radii.md);
    return Container(
      height: 32,
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: c.muted,
        borderRadius: BorderRadius.circular(ec.radii.lg),
      ),
      child: Row(
        children: [
          for (final (tab, (label, icon)) in tabs)
            Expanded(
              child: EcPressable(
                selected: tab == active,
                semanticLabel: label,
                borderRadius: radius,
                onPressed: () => onChanged(tab),
                builder: (context, _) {
                  final on = tab == active;
                  final color = on ? c.foreground : c.mutedForeground;
                  return EcSurface(
                    duration: EcMotion.of(context, EcMotion.press),
                    curve: EcMotion.pressCurve,
                    decoration: BoxDecoration(
                      color: on
                          ? c.background
                          : c.background.withValues(alpha: 0),
                      borderRadius: radius,
                      boxShadow: on ? EcTailwind.shadow : const [],
                    ),
                    child: SizedBox.expand(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 8),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          spacing: 4,
                          children: [
                            Icon(icon, size: 12, color: color),
                            Flexible(
                              child: Text(
                                label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: ecText(
                                  12,
                                  weight: 500,
                                  height: 16 / 12,
                                  color: color,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  );
                },
              ),
            ),
        ],
      ),
    );
  }
}

typedef _VideoSections = ({
  bool transform,
  bool playback,
  bool composite,
  bool cornerPin,
  bool text,
  bool textStyle,
  bool shape,
  bool gif,
});

/// The Video tab: its sections divided as `divide-y [&>*]:py-4`.
class _VideoTab extends StatelessWidget {
  const _VideoTab({required this.sections});

  final ReadonlySignal<_VideoSections> sections;

  @override
  Widget build(BuildContext context) => SignalBuilder(
    builder: (context) {
      final s = sections.value;
      final children = <Widget>[
        if (s.transform) const TransformSection(),
        if (s.playback)
          const Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [PlaybackSection(), CroppingSection()],
          ),
        if (s.composite) const CompositeSection(),
        if (s.cornerPin) const CornerPinSection(),
        if (s.text) const TextSection(slots: {TextSlot.content}),
        if (s.textStyle) const TextSection(slots: {TextSlot.effects}),
        if (s.shape) const ShapeSection(),
        if (s.gif) const GifSection(),
      ];
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (index, child) in children.indexed) ...[
            if (index > 0) const EcSeparator(),
            Padding(
              padding: EdgeInsets.only(
                top: index == 0 ? 0 : 16,
                bottom: index == children.length - 1 ? 0 : 16,
              ),
              child: child,
            ),
          ],
        ],
      );
    },
  );
}

class _EffectsTab extends StatelessWidget {
  const _EffectsTab({required this.kinds});

  final SelectionKinds kinds;

  @override
  Widget build(BuildContext context) {
    final purple = InspectorPalette.purple500;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        if (kinds.hasAdjustment)
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: purple.withValues(alpha: 0.1),
              border: Border.all(color: purple.withValues(alpha: 0.2)),
              borderRadius: BorderRadius.circular(EcRadii.rounded),
            ),
            child: Text(
              context.tr(
                'editor.clipPanel.adjustmentLayerHint',
                'Effects on adjustment layers apply to all items on tracks above.',
              ),
              style: inspectorLabel(context),
            ),
          ),
        const EffectsSection(),
        if (kinds.hasText && !kinds.onlyText) ...[
          const EcSeparator(),
          const TextSection(slots: {TextSlot.effects}),
        ],
      ],
    );
  }
}

/// The sections a host adds for a single clip (`inspector-contributions`).
class InspectorContributions extends StatelessWidget {
  const InspectorContributions({super.key, required this.item});

  final TimelineItem item;

  @override
  Widget build(BuildContext context) {
    final contributions = context.services<EditorCustomization>().contributions;
    return SignalBuilder(
      builder: (context) {
        final sections = [
          for (final section in contributions.value.inspector)
            if (section.when?.call(item) ?? true) section,
        ]..sort((a, b) => a.order.compareTo(b.order));
        if (sections.isEmpty) return const SizedBox.shrink();
        return Padding(
          padding: const EdgeInsets.only(top: 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 12,
            children: [
              for (final section in sections)
                PropertySection(
                  key: ValueKey(section.id),
                  title: section.title,
                  children: [section.builder(context, item)],
                ),
            ],
          ),
        );
      },
    );
  }
}
