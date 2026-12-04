// SPDX-License-Identifier: MIT
//
// clip-panel/text-section: content (layout, spans or plain text, style
// preset and scale), typography, alignment, color, box metrics, and style
// (shadow and stroke). Edits run the web's own `useTextSectionHandlers` on
// the page, by handler name, so spans, layouts and presets behave alike.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import '../widgets/color_picker.dart';
import '../widgets/font_picker.dart';
import '../widgets/inspector_widgets.dart';
import '../widgets/keyframe_toggle.dart';
import '../widgets/number_input.dart';
import '../widgets/slider_input.dart';
import 'section_base.dart';

/// Calls one of the text handlers for the model's items.
class _Text {
  const _Text(this.inspector, this.ids);

  final InspectorService inspector;
  final List<String> ids;

  Json _args(String handler, List<Object?> args) => {
    'itemIds': ids,
    'handler': handler,
    'args': args,
  };

  void call(String handler, [List<Object?> args = const []]) =>
      inspector.run('text', _args(handler, args));

  void live(String handler, [List<Object?> args = const []]) =>
      inspector.live('text', _args(handler, args));

  /// A number control's pair: `handleXLiveChange` while dragging,
  /// `handleXChange` once.
  ({ValueChanged<double> live, ValueChanged<double> commit}) number(
    String name, [
    List<Object?> before = const [],
  ]) => (
    live: (value) => live('handle${name}LiveChange', [...before, value]),
    commit: (value) => call('handle${name}Change', [...before, value]),
  );

  ({ValueChanged<String> live, ValueChanged<String> commit}) color(
    String name, [
    List<Object?> before = const [],
  ]) => (
    live: (value) => live('handle${name}LiveChange', [...before, value]),
    commit: (value) => call('handle${name}Change', [...before, value]),
  );
}

/// Which parts of the text inspector a tab shows (`slots`).
enum TextSlot { content, effects }

class TextSection extends StatelessWidget {
  const TextSection({super.key, required this.slots});

  final Set<TextSlot> slots;

  @override
  Widget build(BuildContext context) => ModelSection(
    section: 'text',
    builder: (context, inspector, model) {
      final text = _Text(inspector, idsOf(model));
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (slots.contains(TextSlot.content))
            _ContentSection(model: model, text: text),
          if (slots.contains(TextSlot.effects))
            _StyleSection(model: model, text: text),
        ],
      );
    },
  );
}

class _ContentSection extends StatelessWidget {
  const _ContentSection({required this.model, required this.text});

  final Json model;
  final _Text text;

  @override
  Widget build(BuildContext context) {
    final shared = model.object('shared') ?? const {};
    final current = model.object('current') ?? const {};
    final ids = text.ids;
    final structured = model.boolean('hasStructuredSpans') ?? false;
    final spanCount = model.integer('activeSpanCount') ?? 1;
    final presetId = shared.string('textStylePresetId');
    final catalog = text.inspector.catalog.value;
    final weights = model.objects('weights');
    final fontWeight = shared.string('fontWeight');
    final canBold = weights.any((w) => w['value'] == 'bold');
    final fontSize = text.number('FontSize');
    final letterSpacing = text.number('LetterSpacing');
    final lineHeight = text.number('LineHeight');
    final padding = text.number('TextPadding');
    final radius = text.number('BackgroundRadius');
    final color = text.color('Color');
    final background = text.color('BackgroundColor');
    Widget toggle(
      IconData icon,
      String label,
      bool on,
      VoidCallback? onPressed,
    ) => InspectorIconButton(
      icon: icon,
      label: label,
      active: on,
      onPressed: onPressed,
    );

    return PropertySection(
      title: context.tr('editor.textSection.sectionTitle', 'Text'),
      icon: LucideIcons.type,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 8,
          children: [
            Row(
              spacing: 6,
              children: [
                for (final (layout, key, fallback, on) in [
                  (
                    'single',
                    'editor.textSection.single',
                    'Single',
                    !structured,
                  ),
                  (
                    'two',
                    'editor.textSection.twoSpans',
                    '2 Spans',
                    spanCount == 2,
                  ),
                  (
                    'three',
                    'editor.textSection.threeSpans',
                    '3 Spans',
                    spanCount >= 3,
                  ),
                ])
                  Expanded(
                    child: PanelButton(
                      expand: true,
                      fontSize: 11,
                      variant: on
                          ? EcButtonVariant.secondary
                          : EcButtonVariant.outline,
                      label: context.tr(key, fallback),
                      onPressed: () =>
                          text.call('handleApplySpanLayout', [layout]),
                    ),
                  ),
              ],
            ),
            EcSelect<String>(
              value: presetId,
              height: 28,
              small: true,
              placeholder: presetId == null
                  ? context.tr('editor.textSection.mixedNone', 'Mixed / None')
                  : context.tr(
                      'editor.textSection.selectPreset',
                      'Select preset',
                    ),
              onChanged: (id) => text.call('handleApplyTextStylePreset', [id]),
              options: [
                for (final preset
                    in catalog?.objects('textStylePresets') ?? const <Json>[])
                  EcSelectOption(preset.string('id')!, preset.string('label')!),
              ],
            ),
            if (structured)
              for (final (index, span) in model.objects('spans').indexed)
                _SpanEditor(index: index, span: span, text: text)
            else
              _TextArea(
                value: shared.string('text') ?? '',
                mixed: shared['text'] == null,
                placeholder: shared['text'] == null
                    ? context.tr('editor.textSection.mixed', 'Mixed')
                    : context.tr(
                        'editor.textSection.enterText',
                        'Enter text...',
                      ),
                onChanged: (value) => text.call('handleTextChange', [value]),
              ),
          ],
        ),
        if (presetId != null)
          PropertyRow(
            label: context.tr('editor.textSection.scale', 'Scale'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: SliderInput(
                    value: shared.number('textStyleScale'),
                    onChanged: (value) =>
                        text.call('handleTextStyleScaleChange', [value]),
                    min: 0.5,
                    max: 6,
                    step: 0.05,
                    unit: 'x',
                    format: (value) => '${value.toStringAsFixed(2)}x',
                  ),
                ),
                KeyframeToggle(
                  itemIds: ids,
                  property: 'textStyleScale',
                  value: current.number('textStyleScale') ?? 1,
                ),
              ],
            ),
          ),
        if (!structured) ...[
          PropertyRow(
            label: context.tr('editor.textSection.font', 'Font'),
            alignTop: true,
            child: FontPicker(
              value: shared.string('fontFamily'),
              placeholder: shared['fontFamily'] == null
                  ? context.tr('editor.textSection.mixed', 'Mixed')
                  : context.tr('editor.textSection.selectFont', 'Select font'),
              onChanged: (family) =>
                  text.call('handleFontFamilyChange', [family]),
            ),
          ),
          PropertyRow(
            label: context.tr('editor.textSection.size', 'Size'),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: NumberInput(
                    value: shared.number('fontSize'),
                    onChanged: fontSize.commit,
                    onLiveChange: fontSize.live,
                    min: 8,
                    max: 500,
                    unit: 'px',
                  ),
                ),
                KeyframeToggle(
                  itemIds: ids,
                  property: 'fontSize',
                  value: current.number('fontSize') ?? 60,
                ),
              ],
            ),
          ),
          PropertyRow(
            label: context.tr('editor.textSection.weight', 'Weight'),
            child: EcSelect<String>(
              value: fontWeight,
              height: 28,
              small: true,
              placeholder: fontWeight == null
                  ? context.tr('editor.textSection.mixed', 'Mixed')
                  : context.tr(
                      'editor.textSection.selectWeight',
                      'Select weight',
                    ),
              onChanged: (value) =>
                  text.call('handleFontWeightChange', [value]),
              options: [
                for (final weight in weights)
                  EcSelectOption(
                    weight.string('value')!,
                    weight.string('label')!,
                  ),
              ],
            ),
          ),
          PropertyRow(
            label: context.tr('editor.textSection.style', 'Style'),
            child: Row(
              spacing: 4,
              children: [
                toggle(
                  LucideIcons.bold,
                  canBold
                      ? context.tr('editor.textSection.bold', 'Bold')
                      : context.tr(
                          'editor.textSection.boldUnavailable',
                          'Bold is not available for this font',
                        ),
                  fontWeight == 'bold',
                  canBold ? () => text.call('handleBoldToggle') : null,
                ),
                toggle(
                  LucideIcons.italic,
                  context.tr('editor.textSection.italic', 'Italic'),
                  shared['fontStyle'] == 'italic',
                  () => text.call('handleItalicToggle'),
                ),
                toggle(
                  LucideIcons.underline,
                  context.tr('editor.textSection.underline', 'Underline'),
                  shared['underline'] == true,
                  () => text.call('handleUnderlineToggle'),
                ),
              ],
            ),
          ),
        ],
        PropertyRow(
          label: context.tr('editor.textSection.align', 'Align'),
          child: Row(
            spacing: 4,
            children: [
              for (final (value, icon, key, fallback) in [
                ('left', LucideIcons.alignLeft, 'alignLeft', 'Align Left'),
                (
                  'center',
                  LucideIcons.alignCenter,
                  'alignCenter',
                  'Align Center',
                ),
                ('right', LucideIcons.alignRight, 'alignRight', 'Align Right'),
              ])
                toggle(
                  icon,
                  context.tr('editor.textSection.$key', fallback),
                  shared['textAlign'] == value,
                  () => text.call('handleTextAlignChange', [value]),
                ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: SizedBox(
                  width: 1,
                  height: 20,
                  child: ColoredBox(color: context.ec.colors.border),
                ),
              ),
              for (final (value, icon, key, fallback) in [
                (
                  'top',
                  LucideIcons.alignStartHorizontal,
                  'alignTop',
                  'Align Top',
                ),
                (
                  'middle',
                  LucideIcons.alignCenterHorizontal,
                  'alignMiddle',
                  'Align Middle',
                ),
                (
                  'bottom',
                  LucideIcons.alignEndHorizontal,
                  'alignBottom',
                  'Align Bottom',
                ),
              ])
                toggle(
                  icon,
                  context.tr('editor.textSection.$key', fallback),
                  shared['verticalAlign'] == value,
                  () => text.call('handleVerticalAlignChange', [value]),
                ),
            ],
          ),
        ),
        if (!structured)
          PropertyRow(
            label: context.tr('editor.textSection.color', 'Color'),
            child: InspectorColorPicker(
              color: shared.string('color') ?? '#ffffff',
              onChanged: color.commit,
              onLiveChange: color.live,
              onReset: () => color.commit('#ffffff'),
              defaultColor: '#ffffff',
              allowAlpha: true,
            ),
          ),
        PropertyRow(
          label: context.tr('editor.textSection.background', 'Background'),
          child: Row(
            spacing: 4,
            children: [
              Expanded(
                child: InspectorColorPicker(
                  color: model.string('backgroundColor') ?? '#000000',
                  onChanged: background.commit,
                  onLiveChange: background.live,
                  allowAlpha: true,
                ),
              ),
              PanelButton(
                variant: EcButtonVariant.ghost,
                fontSize: 11,
                padding: 8,
                tooltip: context.tr(
                  'editor.textSection.clearBackground',
                  'Clear background',
                ),
                label: context.tr('editor.textSection.clear', 'Clear'),
                onPressed: model.boolean('hasAnyBackground') ?? false
                    ? () => text.call('handleBackgroundColorClear')
                    : null,
              ),
            ],
          ),
        ),
        if (!structured)
          PropertyRow(
            label: context.tr('editor.textSection.spacing', 'Spacing'),
            child: NumberInput(
              value: shared.number('letterSpacing'),
              onChanged: letterSpacing.commit,
              onLiveChange: letterSpacing.live,
              min: -20,
              max: 100,
              unit: 'px',
            ),
          ),
        for (final (key, fallback, field, property, edit, min, max, step, unit)
            in [
              (
                'lineHeightShort',
                'Line H.',
                'lineHeight',
                'lineHeight',
                lineHeight,
                0.5,
                3.0,
                0.1,
                'x',
              ),
              (
                'padding',
                'Padding',
                'textPadding',
                'textPadding',
                padding,
                0.0,
                160.0,
                1.0,
                'px',
              ),
              (
                'radius',
                'Radius',
                'backgroundRadius',
                'backgroundRadius',
                radius,
                0.0,
                200.0,
                1.0,
                'px',
              ),
            ])
          PropertyRow(
            label: context.tr('editor.textSection.$key', fallback),
            child: Row(
              spacing: 4,
              children: [
                Expanded(
                  child: NumberInput(
                    value: shared.number(field),
                    onChanged: edit.commit,
                    onLiveChange: edit.live,
                    min: min,
                    max: max,
                    step: step,
                    unit: unit,
                  ),
                ),
                KeyframeToggle(
                  itemIds: ids,
                  property: property,
                  value: current.number(property) ?? 0,
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class _StyleSection extends StatelessWidget {
  const _StyleSection({required this.model, required this.text});

  final Json model;
  final _Text text;

  @override
  Widget build(BuildContext context) {
    final shared = model.object('shared') ?? const {};
    final current = model.object('current') ?? const {};
    final ids = text.ids;
    final presets =
        text.inspector.catalog.value?.objects('textEffectPresets') ??
        const <Json>[];
    final shadowColor = text.color('ShadowColor');
    final strokeColor = text.color('StrokeColor');
    final strokeWidth = shared.number('strokeWidth');
    Widget numberRow(
      String key,
      String fallback,
      String field,
      String property,
      String handler,
      double min,
      double max,
    ) {
      final edit = text.number(handler);
      return PropertyRow(
        label: context.tr('editor.textSection.$key', fallback),
        child: Row(
          spacing: 4,
          children: [
            Expanded(
              child: NumberInput(
                value: shared.number(field),
                onChanged: edit.commit,
                onLiveChange: edit.live,
                min: min,
                max: max,
                unit: 'px',
              ),
            ),
            KeyframeToggle(
              itemIds: ids,
              property: property,
              value: current.number(property) ?? 0,
            ),
          ],
        ),
      );
    }

    return PropertySection(
      title: context.tr('editor.textSection.style', 'Style'),
      icon: LucideIcons.palette,
      children: [
        PropertyRow(
          label: context.tr('editor.textSection.presets', 'Presets'),
          alignTop: true,
          child: Column(
            spacing: 6,
            children: [
              for (var i = 0; i < presets.length; i += 2)
                Row(
                  spacing: 6,
                  children: [
                    for (final preset in presets.skip(i).take(2))
                      Expanded(
                        child: PanelButton(
                          expand: true,
                          fontSize: 11,
                          label: preset.string('label'),
                          onPressed: () => text.call(
                            'handleApplyTextEffectPreset',
                            [preset.string('id')],
                          ),
                        ),
                      ),
                    if (i + 1 >= presets.length) const Spacer(),
                  ],
                ),
            ],
          ),
        ),
        PropertyRow(
          label: context.tr('editor.textSection.shadow', 'Shadow'),
          child: InspectorColorPicker(
            color: (shared.string('shadowColor') ?? '').isEmpty
                ? '#000000'
                : shared.string('shadowColor')!,
            onChanged: shadowColor.commit,
            onLiveChange: shadowColor.live,
            onReset: () => shadowColor.commit('#000000'),
            defaultColor: '#000000',
            allowAlpha: true,
          ),
        ),
        numberRow(
          'shadowX',
          'Shadow X',
          'shadowOffsetX',
          'textShadowOffsetX',
          'ShadowOffsetX',
          -100,
          100,
        ),
        numberRow(
          'shadowY',
          'Shadow Y',
          'shadowOffsetY',
          'textShadowOffsetY',
          'ShadowOffsetY',
          -100,
          100,
        ),
        numberRow(
          'shadowBlur',
          'Shadow B.',
          'shadowBlur',
          'textShadowBlur',
          'ShadowBlur',
          0,
          160,
        ),
        numberRow(
          'strokeWidth',
          'Stroke W.',
          'strokeWidth',
          'strokeWidth',
          'StrokeWidth',
          0,
          24,
        ),
        if (strokeWidth == null || strokeWidth > 0)
          PropertyRow(
            label: context.tr('editor.textSection.stroke', 'Stroke'),
            child: InspectorColorPicker(
              color: (shared.string('strokeColor') ?? '').isEmpty
                  ? '#111827'
                  : shared.string('strokeColor')!,
              onChanged: strokeColor.commit,
              onLiveChange: strokeColor.live,
              onReset: () => strokeColor.commit('#111827'),
              defaultColor: '#111827',
              allowAlpha: true,
            ),
          ),
      ],
    );
  }
}

/// One span's card (`text-span-editors.svelte`): its text, font, size,
/// weight, spacing, color, italic and underline.
class _SpanEditor extends StatelessWidget {
  const _SpanEditor({
    required this.index,
    required this.span,
    required this.text,
  });

  final int index;
  final Json span;
  final _Text text;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final size = text.number('SpanFontSize', [index]);
    final spacing = text.number('SpanLetterSpacing', [index]);
    final color = text.color('SpanColor', [index]);
    final label = span.string('label') ?? '';
    const weights = [
      ('normal', 'regular', 'Regular'),
      ('medium', 'medium', 'Medium'),
      ('semibold', 'semibold', 'Semibold'),
      ('bold', 'bold', 'Bold'),
    ];
    return Container(
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(ec.radii.md),
        border: Border.all(color: ec.colors.border.withValues(alpha: 0.7)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          PropertyGroupHeader(label),
          _TextArea(
            value: span.string('text') ?? '',
            placeholder: span.string('placeholder'),
            minLines: span.integer('rows') ?? 2,
            onChanged: (value) =>
                text.call('handleSpanTextChange', [index, value]),
          ),
          FontPicker(
            value: span.string('fontFamily'),
            placeholder: context.tr(
              'editor.textSection.selectFont',
              'Select font',
            ),
            onChanged: (family) =>
                text.call('handleSpanFontFamilyChange', [index, family]),
          ),
          Row(
            spacing: 8,
            children: [
              Expanded(
                child: NumberInput(
                  label: context.tr('editor.textSection.size', 'Size'),
                  value: span.number('fontSize'),
                  onChanged: size.commit,
                  onLiveChange: size.live,
                  min: 8,
                  max: 500,
                  unit: 'px',
                ),
              ),
              Expanded(
                child: EcSelect<String>(
                  value: span.string('fontWeight'),
                  height: 28,
                  small: true,
                  onChanged: (value) =>
                      text.call('handleSpanWeightChange', [index, value]),
                  options: [
                    for (final (value, key, fallback) in weights)
                      EcSelectOption(
                        value,
                        context.tr(
                          'editor.textSection.fontWeights.$key',
                          fallback,
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
          NumberInput(
            label: context.tr('editor.textSection.spacing', 'Spacing'),
            value: span.number('letterSpacing'),
            onChanged: spacing.commit,
            onLiveChange: spacing.live,
            min: -20,
            max: 100,
            unit: 'px',
          ),
          Row(
            spacing: 8,
            children: [
              Expanded(
                child: InspectorColorPicker(
                  color: span.string('color') ?? '#ffffff',
                  onChanged: color.commit,
                  onLiveChange: color.live,
                  allowAlpha: true,
                ),
              ),
              if (span.boolean('allowItalic') ?? true)
                InspectorIconButton(
                  icon: LucideIcons.italic,
                  label: context.tr(
                    'editor.textSection.italicSpan',
                    'Italic {{label}}',
                    {'label': label},
                  ),
                  active: span.boolean('italic') ?? false,
                  onPressed: () => text.call('handleSpanItalicToggle', [index]),
                ),
              InspectorIconButton(
                icon: LucideIcons.underline,
                label: context.tr(
                  'editor.textSection.underlineSpan',
                  'Underline {{label}}',
                  {'label': label},
                ),
                active: span.boolean('underline') ?? false,
                onPressed: () =>
                    text.call('handleSpanUnderlineToggle', [index]),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The text field (`Textarea min-h-[60px] text-xs`): it keeps what's typed
/// while focused, and sends it a beat after typing pauses, and on leaving.
class _TextArea extends StatefulWidget {
  const _TextArea({
    required this.value,
    required this.onChanged,
    this.placeholder,
    this.mixed = false,
    this.minLines = 3,
  });

  final String value;
  final ValueChanged<String> onChanged;
  final String? placeholder;
  final bool mixed;
  final int minLines;

  @override
  State<_TextArea> createState() => _TextAreaState();
}

class _TextAreaState extends State<_TextArea> {
  late final _controller = TextEditingController(
    text: widget.mixed ? '' : widget.value,
  );
  final _focus = FocusNode();
  final _focused = signal(false);
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() {
      _focused.value = _focus.hasFocus;
      if (!_focus.hasFocus) _flush();
    });
  }

  @override
  void didUpdateWidget(_TextArea old) {
    super.didUpdateWidget(old);
    final next = widget.mixed ? '' : widget.value;
    if (!_focus.hasFocus && _controller.text != next) _controller.text = next;
  }

  @override
  void dispose() {
    _flush();
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _flush() {
    final pending = _debounce?.isActive ?? false;
    _debounce?.cancel();
    _debounce = null;
    if (pending) widget.onChanged(_controller.text);
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final style = EcType.xs.copyWith(color: c.foreground);
    return SignalBuilder(
      builder: (context) => Container(
        constraints: BoxConstraints(minHeight: widget.minLines >= 3 ? 60 : 52),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(ec.radii.md),
          border: Border.all(color: c.input),
          boxShadow: [
            ...EcTailwind.shadowSm,
            if (_focused.value) BoxShadow(color: c.ring, spreadRadius: 1),
          ],
        ),
        child: TextField(
          controller: _controller,
          focusNode: _focus,
          minLines: widget.minLines,
          maxLines: null,
          keyboardType: TextInputType.multiline,
          style: style,
          cursorColor: c.foreground,
          cursorWidth: 1,
          onChanged: (_) {
            _debounce?.cancel();
            _debounce = Timer(const Duration(milliseconds: 250), () {
              _debounce = null;
              widget.onChanged(_controller.text);
            });
          },
          decoration: InputDecoration.collapsed(
            hintText: widget.placeholder,
            hintStyle: style.copyWith(color: c.mutedForeground),
          ),
        ),
      ),
    );
  }
}
