// SPDX-License-Identifier: MIT
//
// Every kit widget in the dark and light themes side by side, to hold up
// against the web editor's. Run it inside a MaterialApp:
// `MaterialApp(home: EcKitGallery())`.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import 'kit.dart';

class EcKitGallery extends StatefulWidget {
  const EcKitGallery({super.key, this.density});

  /// Draws for this density rather than the platform's.
  final EcDensity? density;

  @override
  State<EcKitGallery> createState() => _EcKitGalleryState();
}

class _EcKitGalleryState extends State<EcKitGallery> {
  final _toaster = EcToaster();

  @override
  void dispose() {
    _toaster.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final platform = Theme.of(context).platform;
    Widget pane(EcTheme theme) {
      final data = buildEditorTheme(
        theme.copyWith(density: widget.density),
        platform: platform,
      );
      return Theme(
        data: data,
        child: DefaultTextStyle(
          style: EcType.base.copyWith(color: theme.colors.foreground),
          child: ColoredBox(
            color: theme.colors.background,
            child: _Pane(toaster: _toaster),
          ),
        ),
      );
    }

    return Material(
      child: Stack(
        children: [
          LayoutBuilder(
            builder: (context, constraints) => constraints.maxWidth >= 1000
                ? Row(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Expanded(child: pane(EcTheme.dark)),
                      Expanded(child: pane(EcTheme.light)),
                    ],
                  )
                : ListView(children: [pane(EcTheme.dark), pane(EcTheme.light)]),
          ),
          EcToasterHost(toaster: _toaster),
        ],
      ),
    );
  }
}

class _Pane extends StatefulWidget {
  const _Pane({required this.toaster});

  final EcToaster toaster;

  @override
  State<_Pane> createState() => _PaneState();
}

class _PaneState extends State<_Pane> {
  final _switch = signal(true);
  final _check = signal(true);
  final _slider = signal(40.0);
  final _number = signal<double?>(1920);
  final _opacity = signal<double?>(0.75);
  final _select = signal<String?>('30');
  final _tab = signal('video');
  final _bold = signal(true);
  final _align = signal<Set<String>>({'left'});
  final _snap = signal(true);

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final wide = !context.windowClass.isCompact;
    Widget section(String title, List<Widget> children) => Padding(
      padding: const EdgeInsets.only(bottom: 24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 12,
        children: [
          Text(
            title.toUpperCase(),
            style: ecText(
              10,
              weight: 600,
              height: 1.5,
              tracking: 0.08,
              color: c.mutedForeground,
            ),
          ),
          ...children,
        ],
      ),
    );
    Widget wrap(List<Widget> children) => Wrap(
      spacing: 8,
      runSpacing: 8,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: children,
    );

    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          ec.brightness == Brightness.dark ? 'Dark' : 'Light',
          style: EcType.headline.copyWith(color: c.foreground),
        ),
        const SizedBox(height: 16),
        section('Buttons', [
          for (final size in EcButtonSize.values.where(
            (s) => s != EcButtonSize.icon,
          ))
            wrap([
              for (final variant in EcButtonVariant.values)
                EcButton(
                  label: variant.name,
                  size: size,
                  variant: variant,
                  onPressed: () {},
                ),
            ]),
          wrap([
            EcButton(
              label: 'Export',
              icon: LucideIcons.download,
              onPressed: () {},
            ),
            const EcButton(label: 'Disabled', onPressed: null),
            EcButton(
              size: EcButtonSize.icon,
              variant: EcButtonVariant.outline,
              icon: LucideIcons.plus,
              tooltip: 'Add',
              onPressed: () {},
            ),
            for (final icon in [
              LucideIcons.play,
              LucideIcons.scissors,
              LucideIcons.magnet,
              LucideIcons.undo2,
            ])
              EcIconButton(icon: icon, label: 'Tool', onPressed: () {}),
            SignalBuilder(
              builder: (_) => EcIconButton(
                icon: LucideIcons.magnet,
                label: 'Snap',
                active: _snap.value,
                onPressed: () => _snap.value = !_snap.value,
              ),
            ),
          ]),
        ]),
        section('Fields', [
          const EcInput(placeholder: 'Project name'),
          const EcInput(placeholder: 'Notes', multiline: true),
          wrap([
            SizedBox(
              width: 140,
              child: SignalBuilder(
                builder: (_) => EcNumberField(
                  label: 'W',
                  unit: 'px',
                  value: _number.value,
                  onChanged: (v) => _number.value = v,
                ),
              ),
            ),
            SizedBox(
              width: 140,
              child: SignalBuilder(
                builder: (_) => EcNumberField(
                  label: 'Opacity',
                  step: 0.01,
                  min: 0,
                  max: 1,
                  value: _opacity.value,
                  onChanged: (v) => _opacity.value = v,
                ),
              ),
            ),
            SizedBox(
              width: 140,
              child: EcNumberField(
                label: 'X',
                unit: 'f',
                value: null,
                onChanged: (_) {},
                onUnitTap: () {},
                unitTooltip: 'Frames',
              ),
            ),
            SizedBox(
              width: 140,
              child: EcNumberField(
                label: 'Y',
                value: 0,
                enabled: false,
                onChanged: (_) {},
              ),
            ),
          ]),
          SignalBuilder(
            builder: (_) => EcSlider(
              value: _slider.value,
              onChanged: (v) => _slider.value = v,
            ),
          ),
          SignalBuilder(
            builder: (_) => EcSelect<String>(
              value: _select.value,
              label: 'Frame rate',
              placeholder: 'Frame rate',
              options: const [
                EcSelectOption('24', '24 fps'),
                EcSelectOption('25', '25 fps'),
                EcSelectOption('30', '30 fps'),
                EcSelectOption('60', '60 fps'),
                EcSelectOption('120', '120 fps', enabled: false),
              ],
              onChanged: (v) => _select.value = v,
            ),
          ),
          wrap([
            SignalBuilder(
              builder: (_) => EcSwitch(
                value: _switch.value,
                onChanged: (v) => _switch.value = v,
              ),
            ),
            const EcSwitch(value: false, onChanged: null),
            SignalBuilder(
              builder: (_) => EcCheckbox(
                value: _check.value,
                onChanged: (v) => _check.value = v,
              ),
            ),
            EcCheckbox(value: false, onChanged: (_) {}),
            const EcLabel('Label'),
            const EcLabel('Disabled label', disabled: true),
          ]),
        ]),
        section('Tabs and toggles', [
          SignalBuilder(
            builder: (_) => EcTabs<String>(
              value: _tab.value,
              onChanged: (v) => _tab.value = v,
              tabs: const [
                EcTab('video', label: 'Video'),
                EcTab('audio', label: 'Audio'),
                EcTab('effects', label: 'Effects'),
                EcTab('locked', label: 'Locked', enabled: false),
              ],
            ),
          ),
          wrap([
            SignalBuilder(
              builder: (_) => EcToggle(
                pressed: _bold.value,
                icon: LucideIcons.bold,
                tooltip: 'Bold',
                onChanged: (v) => _bold.value = v,
              ),
            ),
            EcToggle(
              pressed: false,
              icon: LucideIcons.italic,
              variant: EcToggleVariant.outline,
              onChanged: (_) {},
            ),
            SignalBuilder(
              builder: (_) => EcToggleGroup<String>(
                selected: _align.value,
                onChanged: (v) => _align.value = v,
                options: const [
                  EcToggleOption('left', icon: LucideIcons.alignLeft),
                  EcToggleOption('center', icon: LucideIcons.alignCenter),
                  EcToggleOption('right', icon: LucideIcons.alignRight),
                ],
              ),
            ),
          ]),
        ]),
        section('Status', [
          wrap([
            for (final variant in EcBadgeVariant.values)
              EcBadge(variant.name, variant: variant),
          ]),
          const EcProgress(value: 62),
          const EcProgress(value: 30, height: 8),
          const EcSeparator(),
          SizedBox(
            height: 96,
            width: double.infinity,
            child: DecoratedBox(
              decoration: BoxDecoration(
                border: Border.all(color: c.border),
                borderRadius: BorderRadius.circular(ec.radii.md),
              ),
              child: EcScrollArea(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    for (var i = 1; i <= 12; i++)
                      Text('Clip $i', style: EcType.sm),
                  ],
                ),
              ),
            ),
          ),
        ]),
        section('Overlays', [
          wrap([
            EcTooltip(
              message: 'Split at playhead',
              child: EcButton(
                label: 'Tooltip',
                variant: EcButtonVariant.outline,
                onPressed: () {},
              ),
            ),
            EcPopover(
              trigger: (context, open) => EcButton(
                label: 'Popover',
                variant: EcButtonVariant.outline,
                onPressed: open,
              ),
              content: (context) => SizedBox(
                width: 256,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  spacing: 8,
                  children: [
                    Text('Dimensions', style: EcType.title),
                    Text(
                      'Set the canvas size.',
                      style: EcType.sm.copyWith(color: c.mutedForeground),
                    ),
                    EcNumberField(
                      label: 'W',
                      unit: 'px',
                      value: 1920,
                      onChanged: (_) {},
                    ),
                  ],
                ),
              ),
            ),
            EcDropdownMenu(
              trigger: (context, open) => EcButton(
                label: 'Menu',
                trailingIcon: LucideIcons.chevronDown,
                variant: EcButtonVariant.outline,
                onPressed: open,
              ),
              entries: _menu,
            ),
            EcButton(
              label: 'Dialog',
              variant: EcButtonVariant.secondary,
              onPressed: () => showEcDialog<void>(
                context: context,
                title: 'Export settings',
                description: 'Choose how the video is rendered.',
                body: const EcInput(placeholder: 'File name'),
                actions: [
                  Builder(
                    builder: (context) => EcButton(
                      label: 'Export',
                      onPressed: () => Navigator.of(context).pop(),
                    ),
                  ),
                ],
              ),
            ),
            EcButton(
              label: 'Alert',
              variant: EcButtonVariant.destructive,
              onPressed: () => showEcAlertDialog(
                context: context,
                title: 'Delete 3 clips?',
                description: 'This can be undone with Ctrl+Z.',
                confirmLabel: 'Delete',
                destructive: true,
              ),
            ),
            EcButton(
              label: 'Sheet',
              variant: EcButtonVariant.secondary,
              onPressed: () => showEcSheet<void>(
                context: context,
                title: 'Clip',
                builder: (context) => const Padding(
                  padding: EdgeInsets.all(16),
                  child: EcInput(placeholder: 'Name'),
                ),
              ),
            ),
          ]),
          EcContextMenu(
            entries: _menu,
            child: Container(
              height: 64,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: c.timelineBg,
                borderRadius: BorderRadius.circular(ec.radii.md),
                border: Border.all(color: c.border),
              ),
              child: Text(
                'Right-click or long-press',
                style: EcType.sm.copyWith(color: c.mutedForeground),
              ),
            ),
          ),
          wrap([
            for (final type in EcToastType.values)
              EcButton(
                label: type.name,
                size: EcButtonSize.sm,
                variant: EcButtonVariant.ghost,
                onPressed: () => widget.toaster.show(
                  'Export ${type.name}',
                  description: 'project.mp4 · 1080p',
                  type: type,
                  action: type == EcToastType.normal
                      ? EcToastAction('Undo', () {})
                      : null,
                ),
              ),
          ]),
        ]),
        section('Type', [
          Text('Headline · Export settings', style: EcType.headline),
          Text('Title · Properties', style: EcType.title),
          Text('Body · Default UI text and menu items', style: EcType.body),
          Text('Label · Control labels', style: EcType.label),
          Text('Mono · 00:01:23:12  1920×1080  29.97', style: EcType.mono),
        ]),
        section('Tokens', [
          wrap([
            for (final token in ecThemeTokens.where((t) => t != 'radius'))
              EcTooltip(
                message: token,
                child: Container(
                  width: 28,
                  height: 28,
                  decoration: BoxDecoration(
                    color: c[token],
                    borderRadius: BorderRadius.circular(ec.radii.sm),
                    border: Border.all(color: c.border),
                  ),
                ),
              ),
          ]),
        ]),
      ],
    );
    return SingleChildScrollView(
      padding: EdgeInsets.all(wide ? 32 : 16),
      child: content,
    );
  }

  List<EcMenuEntry> _menu() => [
    const EcMenuLabel('Clip'),
    EcMenuItem(
      label: 'Split at playhead',
      icon: LucideIcons.scissors,
      shortcut: 'S',
      onSelected: () {},
    ),
    EcMenuItem(
      label: 'Duplicate',
      icon: LucideIcons.copy,
      shortcut: '⌘D',
      onSelected: () {},
    ),
    EcMenuCheckboxItem(
      label: 'Snapping',
      checked: _snap.value,
      onChanged: (v) => _snap.value = v,
    ),
    const EcMenuSeparator(),
    EcMenuSub(
      label: 'Speed',
      icon: LucideIcons.gauge,
      entries: [
        for (final s in ['0.5×', '1×', '2×'])
          EcMenuItem(label: s, onSelected: () {}),
      ],
    ),
    const EcMenuItem(label: 'Disabled', enabled: false),
    EcMenuItem(
      label: 'Delete',
      icon: LucideIcons.trash2,
      shortcut: '⌫',
      onSelected: () {},
    ),
  ];
}
