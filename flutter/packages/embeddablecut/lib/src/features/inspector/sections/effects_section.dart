// SPDX-License-Identifier: MIT
//
// features/effects/components/effects-section.svelte and gpu-effect-
// panel.svelte: the add-effect picker (effects by category, then presets),
// toggle-all, and a panel per effect whose controls come from the engine's
// own parameter definitions, so every registered effect, an extension's
// included, is editable here: numbers as sliders with their keyframe
// diamonds, switches, selects, colors and text.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../widgets/color_picker.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/keyframe_toggle.dart';
import '../widgets/picker.dart';
import '../widgets/slider_input.dart';
import 'section_base.dart';

/// An effect's definition from the catalog, by its type.
Json? effectDefinition(Json? catalog, String type) {
  for (final category
      in catalog?.objects('effectCategories') ?? const <Json>[]) {
    for (final effect in category.objects('effects')) {
      if (effect.string('id') == type) return effect;
    }
  }
  return null;
}

class EffectsSection extends StatelessWidget {
  const EffectsSection({super.key});

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'effects',
    builder: (context, inspector, model) {
      final ids = idsOf(model);
      final effects = model.objects('effects');
      final catalog = inspector.catalog.value;
      final allEnabled = model.boolean('allEnabled') ?? false;
      String t(String key, String fallback) =>
          context.tr('effects.section.$key', fallback);
      return PropertySection(
        title: t('title', 'Effects'),
        icon: LucideIcons.sparkles,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: Builder(
                    builder: (anchor) => PanelButton(
                      expand: true,
                      icon: LucideIcons.plus,
                      label: t('addEffect', 'Add Effect'),
                      onPressed: () => _openPicker(anchor, inspector, ids),
                    ),
                  ),
                ),
                if (effects.isNotEmpty)
                  PanelButton(
                    padding: 8,
                    tooltip: allEnabled
                        ? t('disableAll', 'Disable All')
                        : t('enableAll', 'Enable All'),
                    icon: allEnabled ? LucideIcons.eyeOff : LucideIcons.eye,
                    onPressed: () =>
                        inspector.run('effect.toggleAll', {'itemIds': ids}),
                  ),
              ],
            ),
          ),
          for (final (index, effect) in effects.indexed)
            _EffectPanel(
              key: ValueKey(effect.string('id')),
              inspector: inspector,
              itemIds: ids,
              effect: effect,
              definition: effectDefinition(catalog, effect.string('type')!),
              canMoveUp: index > 0,
              canMoveDown: index < effects.length - 1,
            ),
          if (effects.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 12),
              child: Text(
                t('emptyState', 'No effects yet'),
                textAlign: TextAlign.center,
                style: inspectorLabel(context),
              ),
            ),
        ],
      );
    },
  );

  Future<void> _openPicker(
    BuildContext anchor,
    InspectorService inspector,
    List<String> ids,
  ) async {
    final catalog = inspector.catalog.value;
    String t(String key, String fallback) =>
        anchor.tr('effects.section.$key', fallback);
    final picked = await showPicker<(String, String)>(
      anchor: anchor,
      searchHint: t('searchEffects', 'Search effects'),
      emptyText: t('noEffectsFound', 'No effects found'),
      groups: [
        for (final category
            in catalog?.objects('effectCategories') ?? const <Json>[])
          PickerGroup(
            anchor.tr(
              'effects.categories.${category.string('category')}',
              category.string('label'),
            ),
            [
              for (final effect in category.objects('effects'))
                PickerOption((
                  'effect',
                  effect.string('id')!,
                ), effect.string('name')!),
            ],
          ),
        PickerGroup(t('presets', 'Presets'), [
          for (final preset
              in catalog?.objects('effectPresets') ?? const <Json>[])
            PickerOption((
              'preset',
              preset.string('id')!,
            ), preset.string('name')!),
        ]),
      ],
    );
    if (picked == null) return;
    final (kind, id) = picked;
    inspector.run(kind == 'effect' ? 'effect.add' : 'effect.preset', {
      'itemIds': ids,
      if (kind == 'effect') 'type': id else 'presetId': id,
    });
  }
}

class _EffectPanel extends StatelessWidget {
  const _EffectPanel({
    super.key,
    required this.inspector,
    required this.itemIds,
    required this.effect,
    required this.definition,
    required this.canMoveUp,
    required this.canMoveDown,
  });

  final InspectorService inspector;
  final List<String> itemIds;
  final Json effect;
  final Json? definition;
  final bool canMoveUp;
  final bool canMoveDown;

  String get _id => effect.string('id')!;

  void _run(String op, [Json args = const {}]) =>
      inspector.run(op, {'itemIds': itemIds, 'effectId': _id, ...args});

  void _set(String key, Object value, {bool live = false}) {
    final args = {
      'itemIds': itemIds,
      'effectId': _id,
      'updates': {key: value},
    };
    live
        ? inspector.live('effect.param', args)
        : inspector.run('effect.param', args);
  }

  @override
  Widget build(BuildContext context) {
    final params = (definition?.objects('params') ?? const <Json>[])
        .where(
          (param) => const {
            'number',
            'boolean',
            'select',
            'color',
            'text',
          }.contains(param.string('type')),
        )
        .toList();
    final values = effect.object('params') ?? const {};
    final visible = effect.strings('visible').toSet();
    final enabled = effect.boolean('enabled') ?? true;
    final keyframeProperties = effect.object('keyframeProperties') ?? const {};
    final keyframeValues = effect.object('keyframeValues') ?? const {};
    final name = definition?.string('name') ?? effect.string('type') ?? '';
    return SignalBuilder(
      builder: (context) {
        final collapsed = inspector.collapsedEffects.value.contains(_id);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _Header(
              label: name,
              enabled: enabled,
              isDefault: effect.boolean('isDefault') ?? true,
              collapsed: params.isEmpty ? null : collapsed,
              canMoveUp: canMoveUp,
              canMoveDown: canMoveDown,
              onToggleCollapsed: () {
                final next = {...inspector.collapsedEffects.value};
                next.contains(_id) ? next.remove(_id) : next.add(_id);
                inspector.collapsedEffects.value = next;
              },
              onMove: (direction) =>
                  _run('effect.move', {'direction': direction}),
              onReset: () => _run('effect.reset'),
              onToggle: () => _run('effect.toggle'),
              onRemove: () => _run('effect.remove'),
            ),
            if (!collapsed) ...[
              if ((effect.boolean('spatial') ?? false) ||
                  effect.string('type') == 'gpu-power-window')
                Padding(
                  padding: const EdgeInsets.fromLTRB(8, 4, 8, 4),
                  child: PanelButton(
                    expand: true,
                    icon: LucideIcons.scan,
                    variant: effect.boolean('editingOnCanvas') ?? false
                        ? EcButtonVariant.primary
                        : EcButtonVariant.outline,
                    label: effect.boolean('editingOnCanvas') ?? false
                        ? context.tr(
                            'effects.powerWindow.editingOnCanvas',
                            'Editing on canvas',
                          )
                        : context.tr(
                            'effects.powerWindow.editOnCanvas',
                            'Edit on canvas',
                          ),
                    onPressed: enabled && itemIds.length == 1
                        ? () => _run('effect.editOnCanvas', {
                            'value':
                                !(effect.boolean('editingOnCanvas') ?? false),
                          })
                        : null,
                  ),
                ),
              for (final param in params)
                if (visible.contains(param.string('key')))
                  _param(
                    context,
                    param,
                    values,
                    enabled,
                    keyframeProperties,
                    keyframeValues,
                  ),
            ],
          ],
        );
      },
    );
  }

  Widget _param(
    BuildContext context,
    Json param,
    Json values,
    bool enabled,
    Json keyframeProperties,
    Json keyframeValues,
  ) {
    final key = param.string('key')!;
    final label = context.tr('effects.params.$key', param.string('label'));
    final value = values[key] ?? param['default'];
    final defaultValue = param['default'];
    final property = keyframeProperties.string(key);
    final reset = ResetButton(
      small: true,
      label:
          '${context.tr('effects.panel.resetToDefaults', 'Reset To Defaults')}: $label',
      onPressed: value == defaultValue || defaultValue == null
          ? null
          : () => _set(key, defaultValue),
    );
    Widget? keyframe() => property == null
        ? null
        : KeyframeToggle(
            itemIds: itemIds,
            property: property,
            value: keyframeValues.number(key) ?? 0,
            disabled: !enabled,
          );
    final Widget control = switch (param.string('type')) {
      'number' => Row(
        spacing: 4,
        children: [
          Expanded(
            child: SliderInput(
              value: (value as num?)?.toDouble(),
              onChanged: (v) => _set(key, v),
              onLiveChange: (v) => _set(key, v, live: true),
              min: param.number('min') ?? 0,
              max: param.number('max') ?? 1,
              step: param.number('step') ?? 0.01,
              enabled: enabled,
            ),
          ),
          ?keyframe(),
          reset,
        ],
      ),
      'boolean' => Row(
        children: [
          PanelButton(
            height: 24,
            variant: value == true
                ? EcButtonVariant.primary
                : EcButtonVariant.outline,
            label: value == true
                ? context.tr('effects.panel.on', 'On')
                : context.tr('effects.panel.off', 'Off'),
            onPressed: enabled ? () => _set(key, value != true) : null,
          ),
          const Spacer(),
          reset,
        ],
      ),
      'select' => Row(
        spacing: 4,
        children: [
          Expanded(
            child: EcSelect<String>(
              value: '$value',
              height: 24,
              small: true,
              onChanged: enabled ? (v) => _set(key, v) : null,
              options: [
                for (final option in param.objects('options'))
                  EcSelectOption(
                    option.string('value')!,
                    context.tr(
                      'effects.options.${option.string('value')}',
                      option.string('label'),
                    ),
                  ),
              ],
            ),
          ),
          reset,
        ],
      ),
      'color' => Row(
        spacing: 4,
        children: [
          Expanded(
            child: InspectorColorPicker(
              color: '$value',
              enabled: enabled,
              allowAlpha: [value, defaultValue].any(
                (v) =>
                    v is String &&
                    RegExp(
                      r'^#[0-9a-f]{8}$',
                      caseSensitive: false,
                    ).hasMatch(v.trim()),
              ),
              onChanged: (v) => _set(key, v),
              onLiveChange: (v) => _set(key, v, live: true),
            ),
          ),
          ?keyframe(),
          reset,
        ],
      ),
      _ => Row(
        spacing: 4,
        children: [
          Expanded(
            child: _TextParam(
              value: '$value',
              enabled: enabled,
              onLive: (v) => _set(key, v, live: true),
              onCommit: (v) => _set(key, v),
            ),
          ),
          reset,
        ],
      ),
    };
    return PropertyRow(label: label, dimmed: !enabled, child: control);
  }
}

/// `EFFECT_HEADER_CLASS`: `border-y border-border/60 bg-muted/35 px-2 py-1`,
/// a fold chevron and name, then move, reset, show and remove.
class _Header extends StatelessWidget {
  const _Header({
    required this.label,
    required this.enabled,
    required this.isDefault,
    required this.collapsed,
    required this.canMoveUp,
    required this.canMoveDown,
    required this.onToggleCollapsed,
    required this.onMove,
    required this.onReset,
    required this.onToggle,
    required this.onRemove,
  });

  final String label;
  final bool enabled;
  final bool isDefault;

  /// Null: an effect without parameters, which doesn't fold.
  final bool? collapsed;
  final bool canMoveUp;
  final bool canMoveDown;
  final VoidCallback onToggleCollapsed;
  final ValueChanged<int> onMove;
  final VoidCallback onReset;
  final VoidCallback onToggle;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    String t(String key, String fallback) =>
        context.tr('effects.panel.$key', fallback);
    Widget action(
      IconData icon,
      String label,
      VoidCallback? onPressed, {
      double opacity = 1,
      Color? color,
    }) => Opacity(
      opacity: onPressed == null ? 1 : opacity,
      child: InspectorIconButton(
        icon: icon,
        label: label,
        dimension: 24,
        iconSize: 12,
        color: color,
        onPressed: onPressed,
      ),
    );
    final touch = context.density.isTouch;
    return Container(
      constraints: BoxConstraints(minHeight: touch ? 44 : 34),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: c.muted.withValues(alpha: 0.35),
        border: Border.symmetric(
          horizontal: BorderSide(color: c.border.withValues(alpha: 0.6)),
        ),
      ),
      child: Row(
        spacing: 8,
        children: [
          Expanded(
            child: collapsed == null
                ? Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: ecText(
                      12,
                      weight: 500,
                      color: c.foreground.withValues(alpha: 0.9),
                    ),
                  )
                : GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: onToggleCollapsed,
                    child: Row(
                      spacing: 4,
                      children: [
                        Icon(
                          collapsed!
                              ? LucideIcons.chevronRight
                              : LucideIcons.chevronDown,
                          size: 14,
                          color: c.mutedForeground,
                        ),
                        Flexible(
                          child: Text(
                            label,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: EcType.xs.copyWith(color: c.mutedForeground),
                          ),
                        ),
                        if (collapsed! && !isDefault)
                          EcTooltip(
                            message: t(
                              'modifiedFromDefaults',
                              'Modified from defaults',
                            ),
                            child: SizedBox.square(
                              dimension: 16,
                              child: Center(
                                child: Container(
                                  width: 6,
                                  height: 6,
                                  decoration: BoxDecoration(
                                    color: c.primary,
                                    shape: BoxShape.circle,
                                  ),
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
          ),
          Row(
            mainAxisSize: MainAxisSize.min,
            spacing: 4,
            children: [
              EcDisabled(
                disabled: !canMoveUp,
                opacity: 0.3,
                child: action(
                  LucideIcons.chevronUp,
                  t('moveUp', 'Move effect up'),
                  () => onMove(-1),
                ),
              ),
              EcDisabled(
                disabled: !canMoveDown,
                opacity: 0.3,
                child: action(
                  LucideIcons.chevronDown,
                  t('moveDown', 'Move effect down'),
                  () => onMove(1),
                ),
              ),
              EcDisabled(
                disabled: isDefault,
                opacity: 0.3,
                child: action(
                  LucideIcons.rotateCcw,
                  t('resetToDefaults', 'Reset To Defaults'),
                  onReset,
                ),
              ),
              action(
                enabled ? LucideIcons.eye : LucideIcons.eyeOff,
                enabled
                    ? t('disableEffect', 'Disable Effect')
                    : t('enableEffect', 'Enable Effect'),
                onToggle,
                color: enabled ? null : c.mutedForeground,
              ),
              action(
                LucideIcons.trash2,
                t('removeEffect', 'Remove Effect'),
                onRemove,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A text parameter (`gpu-effect-panel-text-param-row.svelte`): live on
/// every keystroke, committed on blur.
class _TextParam extends StatefulWidget {
  const _TextParam({
    required this.value,
    required this.enabled,
    required this.onLive,
    required this.onCommit,
  });

  final String value;
  final bool enabled;
  final ValueChanged<String> onLive;
  final ValueChanged<String> onCommit;

  @override
  State<_TextParam> createState() => _TextParamState();
}

class _TextParamState extends State<_TextParam> {
  late final _controller = TextEditingController(text: widget.value);
  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    _focus.addListener(() {
      if (!_focus.hasFocus && _controller.text != widget.value) {
        widget.onCommit(_controller.text);
      }
    });
  }

  @override
  void didUpdateWidget(_TextParam old) {
    super.didUpdateWidget(old);
    if (!_focus.hasFocus) _controller.text = widget.value;
  }

  @override
  void dispose() {
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final style = EcType.xs.copyWith(color: c.foreground);
    return EcDisabled(
      disabled: !widget.enabled,
      child: Container(
        height: 24,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        alignment: Alignment.centerLeft,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(ec.radii.md),
          border: Border.all(color: c.input),
          boxShadow: EcTailwind.shadowSm,
        ),
        child: TextField(
          controller: _controller,
          focusNode: _focus,
          autocorrect: false,
          style: style,
          cursorColor: c.foreground,
          cursorWidth: 1,
          onChanged: widget.onLive,
          onSubmitted: (_) => _focus.unfocus(),
          decoration: const InputDecoration.collapsed(hintText: null),
        ),
      ),
    );
  }
}
