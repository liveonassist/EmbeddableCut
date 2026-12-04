// SPDX-License-Identifier: MIT
//
// The sidebar's catalogs (media-sidebar.svelte, transitions-panel.svelte):
// text templates, shapes, effects and transitions. Each tile adds what it
// shows the way the web's click does: text and shapes on a new layer at the
// playhead, effects on the selected clips (or an adjustment layer), a
// transition on the selected cut. The web's drag onto the timeline isn't
// offered: a tap is the touch equivalent, and the native timeline takes no
// drops from the library.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../engine/bridge_client.dart';
import '../../i18n/strings.dart';
import '../../models/timeline.dart';
import '../../widgets/kit.dart';
import 'library_service.dart';
import 'library_widgets.dart';

Future<void> _add(
  BuildContext context,
  String method, [
  Map<String, Object?>? params,
]) async {
  final library = context.services<LibraryService>();
  try {
    await library.call(method, params);
  } on BridgeException catch (error) {
    library.toast(error.message, type: EcToastType.error);
  }
}

/// Loads the catalogs once, then builds from them.
class _Catalog extends StatelessWidget {
  const _Catalog({required this.builder});

  final Widget Function(BuildContext context, Json catalogs) builder;

  @override
  Widget build(BuildContext context) {
    final library = context.services<LibraryService>();
    unawaited(library.loadCatalogs());
    return SignalBuilder(
      builder: (context) {
        final catalogs = library.catalogs.value;
        if (catalogs == null) return const Center(child: Spinner(size: 20));
        return builder(context, catalogs);
      },
    );
  }
}

/// `overflow-y-auto p-3 space-y-3`.
class _Scroll extends StatelessWidget {
  const _Scroll({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => EcScrollArea(
    padding: const EdgeInsets.all(12),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 12,
      children: children,
    ),
  );
}

// --- text --------------------------------------------------------------------

class TextPanel extends StatelessWidget {
  const TextPanel({super.key});

  static const _groups = [
    ('single', 'editor.mediaSidebar.textGroupSingle'),
    ('two', 'editor.mediaSidebar.textGroupTwoSpans'),
    ('three', 'editor.mediaSidebar.textGroupThreeSpans'),
  ];

  @override
  Widget build(BuildContext context) => _Catalog(
    builder: (context, catalogs) {
      final presets = [
        for (final p in (catalogs['text'] as List?) ?? const []) p as Json,
      ];
      return _Scroll(
        children: [
          SectionLabel(context.t('editor.mediaSidebar.templates')),
          for (final (layout, labelKey) in _groups)
            if (layout == 'single' || presets.any((p) => p['layout'] == layout))
              Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 6,
                children: [
                  SectionLabel(context.t(labelKey)),
                  TileGrid(
                    children: [
                      if (layout == 'single')
                        CatalogTile(
                          label: 'Add Text',
                          preview: const TextPreview(null),
                          onPressed: () => _add(context, 'library.addText'),
                        ),
                      for (final preset in presets)
                        if (preset['layout'] == layout)
                          CatalogTile(
                            label: preset['label'] as String? ?? '',
                            preview: TextPreview(preset),
                            onPressed: () => _add(context, 'library.addText', {
                              'presetId': preset['id'],
                            }),
                          ),
                    ],
                  ),
                ],
              ),
        ],
      );
    },
  );
}

/// A text template's preview card: the web's `textTemplatePreview` snippet,
/// one drawing per `previewKind` on `aspect-video bg-slate-950`.
class TextPreview extends StatelessWidget {
  const TextPreview(this.preset, {super.key});

  final Json? preset;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final sample = (preset?['sample'] as Json?) ?? const {};
    final title = sample['title'] as String? ?? '';
    final subtitle = sample['subtitle'] as String? ?? '';
    final eyebrow = sample['eyebrow'] as String? ?? '';
    TextStyle s(
      double size, {
      int weight = 400,
      Color color = TwColors.white,
      double tracking = 0,
      double height = 1,
      FontStyle? style,
      List<Shadow>? shadows,
    }) => ecText(
      size,
      weight: weight,
      color: color,
      tracking: tracking,
      height: height,
      style: style,
    ).copyWith(shadows: shadows);
    Widget line(String text, TextStyle style, {bool upper = false}) => Text(
      upper ? text.toUpperCase() : text,
      maxLines: 1,
      overflow: TextOverflow.clip,
      softWrap: false,
      textAlign: TextAlign.center,
      style: style,
    );
    Widget card(
      Widget child, {
      Color color = TwColors.slate800,
      Border? border,
    }) => Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(ec.radii.sm),
        border: border,
      ),
      child: child,
    );

    final Widget content = switch (preset?['previewKind']) {
      null => Column(
        mainAxisAlignment: MainAxisAlignment.center,
        spacing: 4,
        children: [
          Icon(
            LucideIcons.type,
            size: 14,
            color: ec.colors.mutedForeground.withValues(alpha: 0.8),
          ),
          line(
            'Text',
            s(
              9,
              tracking: EcTailwind.trackingWide,
              color: ec.colors.mutedForeground.withValues(alpha: 0.8),
            ),
            upper: true,
          ),
        ],
      ),
      'clean' => Center(
        child: line(title, s(10, weight: 700, tracking: -0.05), upper: true),
      ),
      'lower-third' => Align(
        alignment: Alignment.bottomCenter,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(6, 0, 6, 6),
          child: card(
            color: TwColors.slate800.withValues(alpha: 0.95),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              spacing: 2,
              children: [
                line(title, s(8, weight: 600, color: TwColors.slate50)),
                line(subtitle, s(7, color: TwColors.slate300)),
              ],
            ),
          ),
        ),
      ),
      'poster' => Center(
        child: line(
          title,
          s(
            12,
            color: TwColors.amber100,
            tracking: -0.05,
            shadows: const [
              Shadow(
                color: Color(0xD97F1D1D),
                offset: Offset(0, 2),
                blurRadius: 10,
              ),
            ],
          ),
          upper: true,
        ),
      ),
      'outline-pill' => Center(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: TwColors.slate900,
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: TwColors.sky400.withValues(alpha: 0.7)),
          ),
          child: line(
            title,
            s(7, weight: 700, tracking: 0.18, color: TwColors.slate100),
            upper: true,
          ),
        ),
      ),
      'cinematic' => Center(
        child: line(
          title,
          s(
            11,
            color: TwColors.amber100,
            tracking: 0.28,
            shadows: const [
              Shadow(
                color: Color(0xE6111827),
                offset: Offset(0, 2),
                blurRadius: 8,
              ),
            ],
          ),
          upper: true,
        ),
      ),
      'quote' => Padding(
        padding: const EdgeInsets.all(6),
        child: Center(
          child: card(
            Column(
              mainAxisSize: MainAxisSize.min,
              spacing: 2,
              children: [
                line(
                  title,
                  s(
                    8,
                    color: TwColors.slate50,
                    style: FontStyle.italic,
                    height: 1.25,
                  ),
                ),
                line(subtitle, s(7, tracking: 0.08, color: TwColors.slate300)),
              ],
            ),
          ),
        ),
      ),
      'speaker' => Align(
        alignment: Alignment.bottomCenter,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(6, 0, 6, 4),
          child: card(
            color: TwColors.slate800.withValues(alpha: 0.95),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              spacing: 2,
              children: [
                line(title, s(8, weight: 700, color: TwColors.slate50)),
                line(subtitle, s(7, color: TwColors.slate300)),
              ],
            ),
          ),
        ),
      ),
      'neon' => Padding(
        padding: const EdgeInsets.all(6),
        child: Center(
          child: card(
            color: TwColors.cyan950,
            line(
              title,
              s(
                10,
                weight: 600,
                tracking: 0.16,
                color: TwColors.cyan300,
                shadows: const [
                  Shadow(color: Color(0xD922D3EE), blurRadius: 6),
                ],
              ),
              upper: true,
            ),
          ),
        ),
      ),
      'stacked' => Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          line(
            eyebrow,
            s(6, weight: 600, tracking: 0.2, color: TwColors.amber300),
            upper: true,
          ),
          const SizedBox(height: 4),
          line(title, s(10, weight: 700, tracking: -0.04)),
          const SizedBox(height: 2),
          line(subtitle, s(7, color: TwColors.slate300)),
        ],
      ),
      'breaking' => Padding(
        padding: const EdgeInsets.all(6),
        child: Center(
          child: card(
            color: TwColors.slate900,
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                line(
                  eyebrow,
                  s(6, weight: 700, tracking: 0.18, color: TwColors.red300),
                  upper: true,
                ),
                const SizedBox(height: 4),
                line(
                  title,
                  s(9, weight: 700, tracking: -0.04, color: TwColors.slate50),
                ),
                const SizedBox(height: 2),
                line(subtitle, s(7, weight: 600, color: TwColors.amber200)),
              ],
            ),
          ),
        ),
      ),
      'launch' || 'event' => Padding(
        padding: const EdgeInsets.all(6),
        child: Center(
          child: card(
            color: TwColors.slate900,
            border: preset?['previewKind'] == 'launch'
                ? Border.all(color: TwColors.blue800.withValues(alpha: 0.8))
                : null,
            Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                line(
                  eyebrow,
                  s(
                    6,
                    weight: 700,
                    tracking: 0.22,
                    color: preset?['previewKind'] == 'launch'
                        ? TwColors.cyan300
                        : TwColors.rose300,
                  ),
                  upper: true,
                ),
                const SizedBox(height: 4),
                line(
                  title,
                  s(9, weight: 700, color: TwColors.slate50, height: 1.25),
                ),
                const SizedBox(height: 2),
                line(
                  subtitle,
                  s(7, color: TwColors.blue200),
                  upper: preset?['previewKind'] == 'event',
                ),
              ],
            ),
          ),
        ),
      ),
      'badge' => Center(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: TwColors.slate800,
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: TwColors.slate600),
          ),
          child: line(
            title,
            s(7, weight: 700, tracking: 0.18, color: TwColors.slate50),
            upper: true,
          ),
        ),
      ),
      _ => Column(
        mainAxisAlignment: MainAxisAlignment.center,
        spacing: 2,
        children: [
          line(title, s(10, weight: 700, tracking: -0.04), upper: true),
          line(subtitle, s(7, color: TwColors.slate300), upper: true),
        ],
      ),
    };
    return AspectRatio(
      aspectRatio: 16 / 9,
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: TwColors.slate950,
          borderRadius: BorderRadius.circular(ec.radii.sm),
          border: Border.all(color: ec.colors.border),
        ),
        child: FittedBox(
          fit: BoxFit.contain,
          child: SizedBox(width: 96, height: 54, child: content),
        ),
      ),
    );
  }
}

// --- shapes ------------------------------------------------------------------

class ShapesPanel extends StatelessWidget {
  const ShapesPanel({super.key});

  static const _shapes = [
    (
      'rectangle',
      'editor.shapeSection.typeRectangle',
      LucideIcons.square,
      14.0,
      14.0,
    ),
    (
      'circle',
      'editor.shapeSection.typeCircle',
      LucideIcons.circle,
      14.0,
      14.0,
    ),
    (
      'triangle',
      'editor.shapeSection.typeTriangle',
      LucideIcons.triangle,
      14.0,
      14.0,
    ),
    (
      'ellipse',
      'editor.shapeSection.typeEllipse',
      LucideIcons.circle,
      14.0,
      10.0,
    ),
    ('star', 'editor.shapeSection.typeStar', LucideIcons.star, 14.0, 14.0),
    (
      'polygon',
      'editor.shapeSection.typePolygon',
      LucideIcons.hexagon,
      14.0,
      14.0,
    ),
    ('heart', 'editor.shapeSection.typeHeart', LucideIcons.heart, 14.0, 14.0),
  ];

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    Widget swatch({Color? color, Gradient? gradient}) => Container(
      width: 28,
      height: 28,
      decoration: BoxDecoration(
        color: color,
        gradient: gradient,
        borderRadius: BorderRadius.circular(EcRadii.rounded),
        border: Border.all(color: c.border),
      ),
    );
    Widget iconBox(IconData icon, double w, double h) => Container(
      width: 28,
      height: 28,
      decoration: BoxDecoration(
        color: c.secondary.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(EcRadii.rounded),
        border: Border.all(color: c.border),
      ),
      child: Center(
        child: SizedBox(
          width: w,
          height: h,
          child: FittedBox(
            fit: BoxFit.fill,
            child: Icon(icon, size: 14, color: c.mutedForeground),
          ),
        ),
      ),
    );
    return SignalBuilder(
      builder: (context) => _Scroll(
        children: [
          TileGrid(
            children: [
              CatalogTile(
                label: context.t('editor.shapeSection.solidColor'),
                padding: 8,
                radius: ec.radii.lg,
                preview: swatch(color: TwColors.solidShape),
                onPressed: () => _add(context, 'library.addShape', {
                  'shapeType': 'rectangle',
                  'preset': 'solid',
                }),
              ),
              CatalogTile(
                label: context.t('editor.shapeSection.gradient'),
                padding: 8,
                radius: ec.radii.lg,
                preview: swatch(
                  gradient: const LinearGradient(
                    colors: [TwColors.blue500, TwColors.violet500],
                  ),
                ),
                onPressed: () => _add(context, 'library.addShape', {
                  'shapeType': 'rectangle',
                  'preset': 'gradient',
                }),
              ),
              for (final (type, key, icon, w, h) in _shapes)
                CatalogTile(
                  label: context.t(key),
                  padding: 8,
                  radius: ec.radii.lg,
                  preview: iconBox(icon, w, h),
                  onPressed: () =>
                      _add(context, 'library.addShape', {'shapeType': type}),
                ),
              CatalogTile(
                label: context.t('editor.mediaSidebar.pen'),
                tooltip: context.t('editor.mediaSidebar.penToolHint'),
                padding: 8,
                radius: ec.radii.lg,
                preview: iconBox(LucideIcons.pen, 14, 14),
                onPressed: () => _add(context, 'library.startPen'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

// --- effects -----------------------------------------------------------------

class EffectsPanel extends StatelessWidget {
  const EffectsPanel({super.key});

  @override
  Widget build(BuildContext context) => _Catalog(
    builder: (context, catalogs) {
      final ec = context.ec;
      final c = ec.colors;
      final effects = (catalogs['effects'] as Json?) ?? const {};
      final presets = [
        for (final p in (effects['presets'] as List?) ?? const []) p as Json,
      ];
      final categories = [
        for (final p in (effects['categories'] as List?) ?? const []) p as Json,
      ];
      return _Scroll(
        children: [
          EcPressable(
            onPressed: () => _add(context, 'library.addAdjustmentLayer'),
            borderRadius: BorderRadius.circular(ec.radii.lg),
            semanticLabel: context.t(
              'editor.mediaSidebar.blankAdjustmentLayer',
            ),
            builder: (context, interaction) => SignalBuilder(
              builder: (context) {
                final lit = interaction.hovered.value;
                return Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: c.secondary.withValues(alpha: lit ? 0.5 : 0.3),
                    borderRadius: BorderRadius.circular(ec.radii.lg),
                    border: Border.all(
                      color: lit ? c.primary.withValues(alpha: 0.5) : c.border,
                    ),
                  ),
                  child: Row(
                    spacing: 12,
                    children: [
                      Container(
                        width: 32,
                        height: 32,
                        decoration: BoxDecoration(
                          color: c.secondary.withValues(alpha: lit ? 0.7 : 0.5),
                          borderRadius: BorderRadius.circular(ec.radii.md),
                          border: Border.all(color: c.border),
                        ),
                        child: Icon(
                          LucideIcons.layers,
                          size: 16,
                          color: lit ? c.foreground : c.mutedForeground,
                        ),
                      ),
                      Expanded(
                        child: Text(
                          context.t('editor.mediaSidebar.blankAdjustmentLayer'),
                          style: EcType.xs.copyWith(
                            color: lit ? c.foreground : c.mutedForeground,
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 6,
            children: [
              SectionLabel(context.t('editor.mediaSidebar.presets')),
              TileGrid(
                children: [
                  for (final preset in presets)
                    SweepTile(
                      kind: 'effects',
                      entry: preset['key'] as String,
                      label: preset['name'] as String? ?? '',
                      onPressed: () => _add(
                        context,
                        'library.addAdjustmentLayer',
                        {'presetId': preset['id']},
                      ),
                    ),
                ],
              ),
            ],
          ),
          for (final category in categories)
            Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 6,
              children: [
                SectionLabel('${category['category']}'),
                TileGrid(
                  children: [
                    for (final effect
                        in (category['effects'] as List?) ?? const [])
                      SweepTile(
                        kind: 'effects',
                        entry: (effect as Json)['key'] as String,
                        label: effect['name'] as String? ?? '',
                        onPressed: () => _add(context, 'library.addEffect', {
                          'effectId': effect['id'],
                        }),
                      ),
                  ],
                ),
              ],
            ),
        ],
      );
    },
  );
}

// --- transitions -------------------------------------------------------------

class TransitionsPanel extends StatefulWidget {
  const TransitionsPanel({super.key});

  @override
  State<TransitionsPanel> createState() => _TransitionsPanelState();
}

class _TransitionsPanelState extends State<TransitionsPanel> {
  /// Whether a click applies, and the hint saying so: the web's derived
  /// `adjacentInfo`, asked again as the selection and timeline change.
  final _hint = signal<Json?>(null);
  void Function()? _stop;

  @override
  void initState() {
    super.initState();
    final library = context.services<LibraryService>();
    final engine = context.engine;
    _stop = effect(() {
      engine.selectedItemIds.value;
      engine.items.value;
      engine.transitions.value;
      unawaited(
        library
            .call('library.transitionTarget')
            .then((value) {
              if (mounted) _hint.value = value as Json?;
            })
            .catchError((_) {}),
      );
    });
  }

  @override
  void dispose() {
    _stop?.call();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => _Catalog(
    builder: (context, catalogs) {
      final c = context.ec.colors;
      final categories = [
        for (final p in (catalogs['transitions'] as List?) ?? const [])
          p as Json,
      ];
      return SignalBuilder(
        builder: (context) {
          final info = _hint.value;
          final valid = info?['valid'] == true;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 8,
                ),
                decoration: BoxDecoration(
                  color: c.secondary.withValues(alpha: 0.3),
                  border: Border(bottom: BorderSide(color: c.border)),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 8,
                  children: [
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Icon(
                        LucideIcons.info,
                        size: 14,
                        color: c.mutedForeground,
                      ),
                    ),
                    Expanded(
                      child: Text(
                        info?['hint'] as String? ??
                            context.t('editor.transitions.hintSelectClip'),
                        style: EcType.xs.copyWith(
                          height: 1.625,
                          color: valid ? c.primary : c.mutedForeground,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: _Scroll(
                  children: [
                    for (final category in categories)
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        spacing: 8,
                        children: [
                          SectionLabel(category['title'] as String? ?? ''),
                          TileGrid(
                            children: [
                              for (final entry
                                  in (category['transitions'] as List?) ??
                                      const [])
                                _transitionTile(context, entry as Json, valid),
                            ],
                          ),
                        ],
                      ),
                  ],
                ),
              ),
            ],
          );
        },
      );
    },
  );

  Widget _transitionTile(BuildContext context, Json entry, bool valid) {
    final c = context.ec.colors;
    final icon = lucideByName('${entry['icon']}') ?? LucideIcons.blend;
    return SweepTile(
      kind: 'transitions',
      entry: entry['key'] as String,
      label: entry['label'] as String? ?? '',
      tooltip: entry['description'] as String?,
      disabled: !valid,
      padding: 8,
      captionSize: 10,
      radius: context.ec.radii.lg,
      fallback: Center(child: Icon(icon, size: 16, color: c.mutedForeground)),
      onPressed: () => _add(context, 'library.applyTransition', {
        'presentation': entry['id'],
        'direction': entry['direction'],
      }),
    );
  }
}
