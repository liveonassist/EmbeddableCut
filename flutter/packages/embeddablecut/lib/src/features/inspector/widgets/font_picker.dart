// SPDX-License-Identifier: MIT
//
// clip-panel/font-picker.svelte: a `h-7` outline trigger naming the font,
// opening a searchable list of the bundled fonts and Google's. The web
// previews each face as it loads it into the page; the native UI has only
// its own fonts, so the list names the faces without drawing them.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../../editor_scope.dart';
import '../../../widgets/kit.dart';
import '../inspector_service.dart';
import 'inspector_widgets.dart';
import 'picker.dart';

class FontPicker extends StatelessWidget {
  const FontPicker({
    super.key,
    required this.value,
    required this.onChanged,
    this.placeholder,
  });

  final String? value;
  final ValueChanged<String> onChanged;
  final String? placeholder;

  @override
  Widget build(BuildContext context) {
    final inspector = context.services<InspectorService>();
    final c = context.ec.colors;
    return Builder(
      builder: (anchor) => PanelButton(
        expand: true,
        padding: 8,
        onPressed: () async {
          final fonts = await inspector.fonts();
          if (!anchor.mounted) return;
          final picked = await showPicker<String>(
            anchor: anchor,
            selected: value,
            maxHeight: 208,
            searchHint: anchor.tr(
              'editor.fontPicker.searchFonts',
              'Search fonts',
            ),
            emptyText: anchor.tr('editor.fontPicker.noMatch', 'No fonts match'),
            groups: [
              PickerGroup(
                '${anchor.tr('editor.fontPicker.allFonts', 'All fonts')} · '
                '${fonts.length}',
                [
                  for (final font in fonts)
                    PickerOption(
                      font.string('value')!,
                      font.string('label')!,
                      trailing: font.string('value') == value
                          ? Icon(LucideIcons.check, size: 14, color: c.primary)
                          : null,
                    ),
                ],
              ),
            ],
          );
          if (picked != null && picked != value) onChanged(picked);
        },
        child: SignalBuilder(
          builder: (context) => Row(
            children: [
              Expanded(
                child: Text(
                  value ??
                      placeholder ??
                      context.tr('editor.fontPicker.selectFont', 'Select font'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: EcType.xs.copyWith(
                    color: value == null ? c.mutedForeground : c.foreground,
                  ),
                ),
              ),
              Icon(LucideIcons.type, size: 14, color: c.mutedForeground),
            ],
          ),
        ),
      ),
    );
  }
}
