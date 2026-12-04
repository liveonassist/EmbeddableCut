// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';
import 'package:get_it/get_it.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../engine/engine_host.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../theme/ec_theme.dart';
import '../../theme/lucide.g.dart';
import '../../theme/type.dart';
import '../../widgets/ec_toast.dart';
import 'ai_panel.dart';
import 'catalog_panels.dart';
import 'library_service.dart';
import 'media_panel.dart';
import 'stickers_panel.dart';
import 'transcript_panel.dart';

export '../export/export_sheet.dart' show showExportSheet, exportBundle;

/// The web's left sidebar tabs (`sidebar.*` features), with its icons.
enum LibraryTab {
  media('sidebar.media', 'Media', LucideIcons.film),
  text('sidebar.text', 'Text', LucideIcons.type),
  shapes('sidebar.shapes', 'Shapes', LucideIcons.pentagon),
  effects('sidebar.effects', 'Effects', LucideIcons.layers),
  transitions('sidebar.transitions', 'Transitions', LucideIcons.blend),
  stickers('sidebar.stickers', 'Stickers', LucideIcons.sticker),
  transcript('sidebar.transcript', 'Transcript', LucideIcons.captions),
  ai('sidebar.ai', 'AI', LucideIcons.wandSparkles);

  const LibraryTab(this.feature, this.label, this.icon);

  /// The feature id that hides or locks it.
  final String feature;
  final String label;
  final IconData icon;

  /// The web's own name for the tab (`editor.mediaSidebar.*`).
  String get labelKey => switch (this) {
    stickers => 'lottieBrowser.tabLabel',
    transcript => 'transcript.tabLabel',
    _ => 'editor.mediaSidebar.$name',
  };

  /// The `ai.*` feature the tab also needs, as the web's `TAB_FEATURES`.
  String? get aiFeature => switch (this) {
    transcript => 'ai.transcript',
    ai => 'ai.generate',
    _ => null,
  };
}

/// One of the library's tabs: what can be added to the timeline. Scrolls
/// itself; the shell gives it a box.
class LibraryPanel extends StatelessWidget {
  const LibraryPanel({super.key, required this.tab});

  final LibraryTab tab;

  @override
  Widget build(BuildContext context) {
    final features = context.services<EditorCustomization>().features;
    return SignalBuilder(
      builder: (context) {
        final ai = tab.aiFeature;
        if (ai != null && !features.value.enabled(ai)) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Text(
                context.t(tab.labelKey),
                style: EcType.sm.copyWith(
                  color: context.ec.colors.mutedForeground,
                ),
              ),
            ),
          );
        }
        return KeyedSubtree(
          key: ValueKey(tab),
          child: switch (tab) {
            LibraryTab.media => const MediaPanel(),
            LibraryTab.text => const TextPanel(),
            LibraryTab.shapes => const ShapesPanel(),
            LibraryTab.effects => const EffectsPanel(),
            LibraryTab.transitions => const TransitionsPanel(),
            LibraryTab.stickers => const StickersPanel(),
            LibraryTab.transcript => const TranscriptPanel(),
            LibraryTab.ai => const AiPanel(),
          },
        );
      },
    );
  }
}

/// Registers the library's and export's services in an editor's container.
void registerLibrary(GetIt services) {
  services.registerSingleton(
    LibraryService(services<EngineHost>(), services<EcToaster>()),
    dispose: (library) => library.dispose(),
  );
}
