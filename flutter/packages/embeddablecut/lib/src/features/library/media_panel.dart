// SPDX-License-Identifier: MIT
//
// media-library.svelte: the header's import, URL, health, missing and
// selection actions; the engine's error and notices; search, type filter,
// sort, card size and grid/list; the sections by type; and the background
// task bars. The Scenes browser (AI scene search) isn't offered natively.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../engine/device_files.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../models/project.dart';
import '../../widgets/kit.dart';
import 'library_models.dart';
import 'library_service.dart';
import 'library_widgets.dart';
import 'media_actions.dart';
import 'media_card.dart';

class MediaPanel extends StatelessWidget {
  const MediaPanel({super.key});

  @override
  Widget build(BuildContext context) {
    final library = context.services<LibraryService>();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const _Header(),
        const _Banners(),
        const _Controls(),
        const _CompositionBanner(),
        const Expanded(child: _Content()),
        TaskBars(
          onCancel: (kind) =>
              library.call('library.cancelTasks', {'kind': kind}),
        ),
      ],
    );
  }
}

/// `flex items-center gap-1.5 h-7 px-2.5 rounded-md border bg-secondary
/// text-muted-foreground hover:text-primary hover:bg-primary/10`: the
/// header's secondary actions, and its destructive and primary variants.
class _HeaderButton extends StatelessWidget {
  const _HeaderButton({
    required this.icon,
    required this.tooltip,
    this.label,
    this.onPressed,
    this.tone = _Tone.secondary,
    this.radius,
  });

  final IconData icon;
  final String? label;
  final String tooltip;
  final VoidCallback? onPressed;
  final _Tone tone;
  final BorderRadius? radius;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final shape = radius ?? BorderRadius.circular(ec.radii.md);
    final touch = context.density.isTouch;
    return EcDisabled(
      disabled: onPressed == null,
      opacity: 0.4,
      child: EcTooltip(
        message: tooltip,
        child: EcPressable(
          onPressed: onPressed,
          borderRadius: shape,
          semanticLabel: tooltip,
          builder: (context, interaction) => SignalBuilder(
            builder: (context) {
              final hot = interaction.hovered.value;
              final (fill, border, ink) = switch (tone) {
                _Tone.primary => (
                  hot ? c.primary.withValues(alpha: 0.9) : c.primary,
                  null,
                  c.primaryForeground,
                ),
                _Tone.destructive => (
                  c.destructive.withValues(alpha: hot ? 0.2 : 0.1),
                  c.destructive.withValues(alpha: hot ? 0.4 : 0.25),
                  c.destructive,
                ),
                _Tone.secondary => (
                  hot ? c.primary.withValues(alpha: 0.1) : c.secondary,
                  hot ? c.primary.withValues(alpha: 0.4) : c.border,
                  hot ? c.primary : c.mutedForeground,
                ),
              };
              return AnimatedContainer(
                duration: EcMotion.of(context, EcMotion.press),
                height: touch ? 36 : 28,
                constraints: BoxConstraints(minWidth: touch ? 36 : 28),
                padding: EdgeInsets.symmetric(
                  horizontal: label == null ? 0 : 10,
                ),
                decoration: BoxDecoration(
                  color: fill,
                  borderRadius: shape,
                  border: border == null ? null : Border.all(color: border),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  mainAxisAlignment: MainAxisAlignment.center,
                  spacing: 6,
                  children: [
                    Icon(icon, size: 14, color: ink),
                    if (label case final text?)
                      Text(text, style: EcType.xs.copyWith(color: ink)),
                  ],
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}

enum _Tone { primary, secondary, destructive }

/// The header's actions, their labels dropping as the panel narrows, as the
/// web's container queries drop them.
class _Header extends StatelessWidget {
  const _Header();

  @override
  Widget build(BuildContext context) {
    final library = context.services<LibraryService>();
    final engine = context.engine;
    final features = context.services<EditorCustomization>().features;
    final c = context.ec.colors;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.border)),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final width = constraints.maxWidth;
          return SignalBuilder(
            builder: (context) {
              final project = engine.project.value;
              final media = engine.media.value;
              final missing = [
                for (final id in engine.brokenMediaIds.value)
                  if (media.containsKey(id)) id,
              ];
              final selected = library.selection.value;
              final proxyStatus = engine.proxyStatus.value;
              final proxyable = [
                for (final id in selected)
                  if ((library.flags.value[id]?.canProxy ?? false) &&
                      proxyStatus[id] != 'ready' &&
                      proxyStatus[id] != 'generating')
                    id,
              ];
              final gallery = pickerPrefersGallery;
              final ready = project != null;
              final radius = context.ec.radii.md;
              return SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  spacing: 8,
                  children: [
                    if (library.localSource.value)
                      Row(
                        children: [
                          _HeaderButton(
                            icon: LucideIcons.folderOpen,
                            tone: _Tone.primary,
                            label: width >= 260
                                ? context.t('media.library.import')
                                : null,
                            tooltip: context.t(
                              'media.library.importMediaFiles',
                            ),
                            radius: BorderRadius.horizontal(
                              left: Radius.circular(radius),
                            ),
                            onPressed: ready
                                ? () => importMedia(
                                    context,
                                    mode: gallery ? null : ImportMode.copy,
                                  )
                                : null,
                          ),
                          Container(
                            width: 1,
                            height: context.density.isTouch ? 36 : 28,
                            color: c.primaryForeground.withValues(alpha: 0.2),
                          ),
                          EcDropdownMenu(
                            align: EcAlign.start,
                            entries: () => [
                              if (gallery) ...[
                                EcMenuItem(
                                  label: tx(
                                    context,
                                    'media.library.importPhotos',
                                    'Photos and videos',
                                  ),
                                  icon: LucideIcons.image,
                                  onSelected: () =>
                                      importMedia(context, gallery: true),
                                ),
                                EcMenuItem(
                                  label: tx(
                                    context,
                                    'media.library.importFiles',
                                    'Browse files',
                                  ),
                                  icon: LucideIcons.folderOpen,
                                  onSelected: () =>
                                      importMedia(context, gallery: false),
                                ),
                              ] else ...[
                                EcMenuItem(
                                  label: context.t(
                                    'media.library.importCopyToWorkspace',
                                  ),
                                  icon: LucideIcons.folderOpen,
                                  onSelected: () => importMedia(
                                    context,
                                    mode: ImportMode.copy,
                                  ),
                                ),
                                EcMenuItem(
                                  label: context.t(
                                    'media.library.importLinkOriginal',
                                  ),
                                  icon: LucideIcons.link,
                                  onSelected: () => importMedia(
                                    context,
                                    mode: ImportMode.link,
                                  ),
                                ),
                              ],
                            ],
                            trigger: (context, open) => _HeaderButton(
                              icon: LucideIcons.chevronDown,
                              tone: _Tone.primary,
                              tooltip: context.t(
                                'media.library.importMoreOptions',
                              ),
                              radius: BorderRadius.horizontal(
                                right: Radius.circular(radius),
                              ),
                              onPressed: ready ? open : null,
                            ),
                          ),
                        ],
                      ),
                    if (library.urlSource.value || library.localSource.value)
                      _HeaderButton(
                        icon: LucideIcons.link,
                        label: width >= 360
                            ? context.t('media.library.url')
                            : null,
                        tooltip: library.urlSource.value
                            ? context.t('media.urlMedia.streamTitle')
                            : context.t('media.library.importMediaFromUrl'),
                        onPressed: ready
                            ? () => showImportUrlDialog(context)
                            : null,
                      ),
                    if (library.isScanning.value)
                      _HeaderButton(
                        icon: LucideIcons.scanSearch,
                        label: width >= 380
                            ? context.t(
                                'media.library.checkingWorkspaceHealthShort',
                              )
                            : null,
                        tooltip: context.t(
                          'media.library.checkingWorkspaceHealth',
                        ),
                      ),
                    if (missing.isNotEmpty)
                      _HeaderButton(
                        icon: LucideIcons.link2Off,
                        tone: _Tone.destructive,
                        label: width >= 340
                            ? context.t(
                                'media.library.missingCount',
                                count: missing.length,
                              )
                            : null,
                        tooltip: context.t(
                          'media.library.viewMissingMedia',
                          params: {'count': missing.length},
                        ),
                        onPressed: () => _showMissing(context, missing),
                      ),
                    if (selected.isNotEmpty) ...[
                      if (width >= 300)
                        Container(width: 1, height: 16, color: c.border),
                      _SelectionBadge(count: selected.length),
                      if (proxyable.isNotEmpty &&
                          features.value.shows('media.proxy'))
                        _HeaderButton(
                          icon: LucideIcons.zap,
                          label: width >= 440
                              ? context.t(
                                  'media.library.proxyCount',
                                  count: proxyable.length,
                                )
                              : null,
                          tooltip: context.t(
                            'media.library.generateProxiesForSelected',
                            count: proxyable.length,
                          ),
                          onPressed: features.value.enabled('media.proxy')
                              ? () => library.call('library.proxies', {
                                  'mediaIds': proxyable,
                                  'action': 'generate',
                                })
                              : null,
                        ),
                      if (features.value.shows('media.delete'))
                        _HeaderButton(
                          icon: LucideIcons.trash2,
                          tone: _Tone.destructive,
                          label: width >= 400
                              ? context.t('common.delete')
                              : null,
                          tooltip: context.t(
                            'media.library.deleteSelectedAssets',
                          ),
                          onPressed: features.value.enabled('media.delete')
                              ? () => deleteMedia(context, selected)
                              : null,
                        ),
                    ],
                  ],
                ),
              );
            },
          );
        },
      ),
    );
  }

  /// The web's missing media dialog, reduced to what a device can do:
  /// point each item at its file again.
  static Future<void> _showMissing(BuildContext context, List<String> ids) {
    final engine = context.engine;
    final features = context.services<EditorCustomization>().features.value;
    Widget list(BuildContext context) => SignalBuilder(
      builder: (context) {
        final media = engine.media.value;
        final broken = engine.brokenMediaIds.value;
        final c = context.ec.colors;
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 8,
          children: [
            for (final id in ids)
              if (media[id] case final item?)
                Row(
                  spacing: 8,
                  children: [
                    Icon(
                      broken.contains(id)
                          ? LucideIcons.link2Off
                          : LucideIcons.check,
                      size: 14,
                      color: broken.contains(id)
                          ? c.destructive
                          : TwColors.green500,
                    ),
                    Expanded(
                      child: Text(
                        item.fileName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: EcType.sm,
                      ),
                    ),
                    if (broken.contains(id) && features.shows('media.relink'))
                      EcButton(
                        label: context.t('media.card.relinkFile'),
                        icon: LucideIcons.refreshCw,
                        size: EcButtonSize.sm,
                        variant: EcButtonVariant.outline,
                        onPressed: features.enabled('media.relink')
                            ? () => relinkMedia(context, item)
                            : null,
                      ),
                  ],
                ),
          ],
        );
      },
    );
    final title = context.t(
      'media.library.viewMissingMedia',
      params: {'count': ids.length},
    );
    if (context.prefersSheets) {
      return showEcSheet<void>(
        context: context,
        title: title,
        builder: (_) => scoped(
          context,
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            child: Builder(builder: list),
          ),
        ),
      );
    }
    return showEcDialog<void>(
      context: context,
      title: title,
      body: scoped(context, Builder(builder: list)),
    );
  }
}

/// `h-7 pl-2 pr-1 rounded-md bg-accent/50 border`: the selection count and
/// its clear button.
class _SelectionBadge extends StatelessWidget {
  const _SelectionBadge({required this.count});

  final int count;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = context.density.isTouch;
    return Container(
      height: touch ? 36 : 28,
      padding: const EdgeInsets.only(left: 8, right: 4),
      decoration: BoxDecoration(
        color: c.accent.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(ec.radii.md),
        border: Border.all(color: c.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 2,
        children: [
          Text(
            context.t('media.library.selectedCount', count: count),
            style: EcType.xs.copyWith(fontFeatures: EcType.tabular),
          ),
          EcIconButton(
            icon: LucideIcons.x,
            label: context.t('media.library.clearSelection'),
            dimension: touch ? 32 : 20,
            iconSize: 12,
            onPressed: context.services<LibraryService>().clearSelection,
          ),
        ],
      ),
    );
  }
}

/// The engine's error (with its link to copy) and notice.
class _Banners extends StatelessWidget {
  const _Banners();

  @override
  Widget build(BuildContext context) {
    final engine = context.engine;
    final editor = context.editor;
    final library = context.services<LibraryService>();
    return SignalBuilder(
      builder: (context) {
        final error = engine.mediaError.value;
        final notice = engine.mediaNotification.value;
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (error != null)
              NoticeBanner(
                type: 'error',
                message: error,
                dismissLabel: context.t('media.library.dismiss'),
                onDismiss: () => editor.invoke('media.clearError'),
                child: switch (library.errorLink.value) {
                  final link? => Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Row(
                      spacing: 6,
                      children: [
                        Flexible(
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: context.ec.colors.muted,
                              borderRadius: BorderRadius.circular(
                                EcRadii.rounded,
                              ),
                            ),
                            child: SelectableText(
                              link,
                              style: ecText(11, mono: true),
                            ),
                          ),
                        ),
                        EcIconButton(
                          icon: LucideIcons.copy,
                          label: context.t('media.library.copyToClipboard'),
                          dimension: 20,
                          iconSize: 12,
                          onPressed: () =>
                              Clipboard.setData(ClipboardData(text: link)),
                        ),
                      ],
                    ),
                  ),
                  null => null,
                },
              ),
            if (notice != null && notice['message'] is String)
              NoticeBanner(
                type: notice['type'] as String? ?? 'info',
                message: notice['message']! as String,
                onDismiss: () => editor.invoke('media.clearNotification'),
              ),
          ],
        );
      },
    );
  }
}

/// Search, the type filter, sort, card size and the grid/list switch.
class _Controls extends StatelessWidget {
  const _Controls();

  @override
  Widget build(BuildContext context) {
    final library = context.services<LibraryService>();
    final touch = context.density.isTouch;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final wide = constraints.maxWidth >= 280;
          return SignalBuilder(
            builder: (context) {
              final kind = library.kind.value;
              final c = context.ec.colors;
              Widget chip({
                required IconData icon,
                required String label,
                required bool on,
                required VoidCallback open,
              }) => _Chip(
                icon: icon,
                label: wide ? label : null,
                on: on,
                onPressed: open,
              );
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 8,
                children: [
                  SearchField(
                    value: library.query.value,
                    placeholder: context.t('media.searchMedia'),
                    onChanged: (value) => library.query.value = value,
                  ),
                  Row(
                    spacing: 6,
                    children: [
                      Flexible(
                        child: EcDropdownMenu(
                          align: EcAlign.start,
                          entries: () => [
                            EcMenuItem(
                              label: context.t('media.library.allTypes'),
                              onSelected: () => library.kind.value = null,
                            ),
                            const EcMenuSeparator(),
                            for (final (k, icon) in [
                              (MediaKind.video, LucideIcons.video),
                              (MediaKind.audio, LucideIcons.fileAudio),
                              (MediaKind.image, LucideIcons.image),
                              (MediaKind.lottie, LucideIcons.fileJson),
                            ])
                              EcMenuItem(
                                label: context.t('media.type.${k.name}'),
                                icon: icon,
                                onSelected: () => library.kind.value = k,
                              ),
                          ],
                          trigger: (context, open) => chip(
                            icon: LucideIcons.filter,
                            label: kind == null
                                ? context.t('media.library.allShort')
                                : context.t(
                                    'media.library.typeShort.${kind.name}',
                                  ),
                            on: kind != null,
                            open: open,
                          ),
                        ),
                      ),
                      Flexible(
                        child: EcDropdownMenu(
                          align: EcAlign.start,
                          entries: () => [
                            for (final sort in MediaSort.values)
                              EcMenuItem(
                                label: context.t(sort.labelKey),
                                onSelected: () => library.sort.value = sort,
                              ),
                          ],
                          trigger: (context, open) => chip(
                            icon: LucideIcons.arrowUpNarrowWide,
                            label: context.t(
                              'media.library.sortShort.${library.sort.value.name}',
                            ),
                            on: false,
                            open: open,
                          ),
                        ),
                      ),
                      Expanded(
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.end,
                          spacing: 8,
                          children: [
                            if (library.view.value == MediaView.grid)
                              Flexible(
                                child: ConstrainedBox(
                                  constraints: const BoxConstraints(
                                    maxWidth: 96,
                                    minWidth: 24,
                                  ),
                                  child: EcSlider(
                                    value: library.itemSize.value.toDouble(),
                                    min: 1,
                                    max: 5,
                                    step: 1,
                                    semanticLabel: context.t(
                                      'media.library.gridItemSize',
                                    ),
                                    onChanged: (value) =>
                                        library.itemSize.value = value.round(),
                                  ),
                                ),
                              ),
                            Container(
                              decoration: BoxDecoration(
                                color: c.secondary,
                                borderRadius: BorderRadius.circular(
                                  EcRadii.rounded,
                                ),
                                border: Border.all(color: c.border),
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  for (final (view, icon) in [
                                    (MediaView.grid, LucideIcons.grid3x3),
                                    (MediaView.list, LucideIcons.list),
                                  ])
                                    _ViewButton(
                                      icon: icon,
                                      on: library.view.value == view,
                                      label: view.name,
                                      size: touch ? 32 : 24,
                                      onPressed: () =>
                                          library.view.value = view,
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ],
              );
            },
          );
        },
      ),
    );
  }
}

/// `h-6 bg-secondary border text-[10px] px-2`, primary when it's filtering.
class _Chip extends StatelessWidget {
  const _Chip({
    required this.icon,
    required this.label,
    required this.on,
    required this.onPressed,
  });

  final IconData icon;
  final String? label;
  final bool on;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = context.density.isTouch;
    final shape = BorderRadius.circular(ec.radii.md);
    return EcPressable(
      onPressed: onPressed,
      borderRadius: shape,
      semanticLabel: label,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hot = interaction.hovered.value;
          final ink = on || hot ? c.primary : c.mutedForeground;
          return Container(
            height: touch ? 32 : 24,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            decoration: BoxDecoration(
              color: on && hot ? c.primary.withValues(alpha: 0.1) : c.secondary,
              borderRadius: shape,
              border: Border.all(
                color: on
                    ? c.primary
                    : hot
                    ? c.primary.withValues(alpha: 0.5)
                    : c.border,
              ),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              spacing: 4,
              children: [
                Icon(icon, size: 10, color: ink),
                if (label case final text?)
                  Flexible(
                    child: Text(
                      text,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: ecText(10, weight: 500, color: ink),
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _ViewButton extends StatelessWidget {
  const _ViewButton({
    required this.icon,
    required this.on,
    required this.label,
    required this.size,
    required this.onPressed,
  });

  final IconData icon;
  final bool on;
  final String label;
  final double size;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return EcPressable(
      onPressed: onPressed,
      toggled: on,
      semanticLabel: label,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) => Container(
          width: size,
          height: size,
          color: on ? c.primary.withValues(alpha: 0.1) : null,
          child: Icon(
            icon,
            size: 12,
            color: on
                ? c.primary
                : interaction.hovered.value
                ? c.foreground
                : c.mutedForeground,
          ),
        ),
      ),
    );
  }
}

/// Inside a compound clip: the way back to the timeline it's in.
class _CompositionBanner extends StatelessWidget {
  const _CompositionBanner();

  @override
  Widget build(BuildContext context) {
    final engine = context.engine;
    final editor = context.editor;
    return SignalBuilder(
      builder: (context) {
        final crumbs = engine.breadcrumbs.value;
        if (engine.activeCompositionId.value == null || crumbs.length < 2) {
          return const SizedBox.shrink();
        }
        final label = crumbs.last['label'] as String? ?? '';
        return Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          decoration: BoxDecoration(
            color: TwColors.violet500.withValues(alpha: 0.1),
            border: Border(
              bottom: BorderSide(
                color: TwColors.violet500.withValues(alpha: 0.3),
              ),
            ),
          ),
          child: Row(
            spacing: 8,
            children: [
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => editor.invoke('navigation.exitComposition'),
                child: EcTapTarget(
                  child: Row(
                    spacing: 6,
                    children: [
                      const Icon(
                        LucideIcons.arrowLeft,
                        size: 14,
                        color: TwColors.violet300,
                      ),
                      Text(
                        context.t('media.library.back'),
                        style: EcType.xs.copyWith(color: TwColors.violet300),
                      ),
                    ],
                  ),
                ),
              ),
              Text(
                '/',
                style: EcType.xs.copyWith(
                  color: TwColors.violet400.withValues(alpha: 0.6),
                ),
              ),
              Expanded(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: EcType.xs.copyWith(
                    color: TwColors.violet300,
                    fontWeight: FontWeight.w500,
                    fontVariations: const [FontVariation('wght', 500)],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

/// The sections, or the loading and empty states.
class _Content extends StatelessWidget {
  const _Content();

  @override
  Widget build(BuildContext context) {
    final library = context.services<LibraryService>();
    final engine = context.engine;
    return SignalBuilder(
      builder: (context) {
        final items = filterMedia(
          engine.media.value.values,
          query: library.query.value,
          kind: library.kind.value,
          sort: library.sort.value,
        );
        final groups = groupMedia(items);
        if (groups.isEmpty) {
          if (library.isLoading.value) return const _Loading();
          return _Empty(
            local: library.localSource.value,
            url: library.urlSource.value,
          );
        }
        final ordered = [for (final item in items) item.id];
        final closed = library.closedGroups.value;
        final list = library.view.value == MediaView.list;
        final size = library.itemSize.value;
        return GestureDetector(
          behavior: HitTestBehavior.translucent,
          // A click between cards clears the selection, as on the web.
          onTap: context.density.isTouch ? null : library.clearSelection,
          child: EcScrollArea(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final (group, members) in groups) ...[
                  _GroupHeader(
                    group: group,
                    count: members.length,
                    open: !closed.contains(group),
                    onToggle: () =>
                        library.closedGroups.value = closed.contains(group)
                        ? ({...closed}..remove(group))
                        : {...closed, group},
                  ),
                  if (!closed.contains(group))
                    Padding(
                      padding: const EdgeInsets.only(top: 4, bottom: 8),
                      child: list
                          ? Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              spacing: 4,
                              children: [
                                for (final media in members)
                                  MediaCard(
                                    key: ValueKey(media.id),
                                    media: media,
                                    list: true,
                                    ordered: ordered,
                                  ),
                              ],
                            )
                          : _Grid(
                              members: members,
                              size: size,
                              ordered: ordered,
                            ),
                    ),
                ],
              ],
            ),
          ),
        );
      },
    );
  }
}

class _Grid extends StatelessWidget {
  const _Grid({
    required this.members,
    required this.size,
    required this.ordered,
  });

  final List<MediaAsset> members;
  final int size;
  final List<String> ordered;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final gap = gridGap[size] ?? 8;
      final layout = gridColumns(
        constraints.maxWidth,
        gridMinSize[size] ?? 140,
        gap,
      );
      return Wrap(
        spacing: gap,
        runSpacing: gap,
        children: [
          for (final media in members)
            SizedBox(
              key: ValueKey(media.id),
              width: layout.width,
              child: MediaCard(media: media, list: false, ordered: ordered),
            ),
        ],
      );
    },
  );
}

/// `flex items-center gap-2 w-full py-2 hover:bg-secondary/50 rounded-md`.
class _GroupHeader extends StatelessWidget {
  const _GroupHeader({
    required this.group,
    required this.count,
    required this.open,
    required this.onToggle,
  });

  final MediaGroup group;
  final int count;
  final bool open;
  final VoidCallback onToggle;

  static const _icons = {
    MediaGroup.video: LucideIcons.video,
    MediaGroup.audio: LucideIcons.fileAudio,
    MediaGroup.image: LucideIcons.image,
    MediaGroup.gif: LucideIcons.film,
    MediaGroup.lottie: LucideIcons.fileJson,
  };

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return EcPressable(
      onPressed: onToggle,
      sink: false,
      toggled: open,
      borderRadius: BorderRadius.circular(ec.radii.md),
      semanticLabel: context.t(group.labelKey),
      builder: (context, interaction) => SignalBuilder(
        builder: (context) => Container(
          padding: EdgeInsets.symmetric(
            horizontal: 8,
            vertical: context.density.isTouch ? 12 : 8,
          ),
          transform: Matrix4.translationValues(-8, 0, 0),
          decoration: BoxDecoration(
            color: interaction.hovered.value
                ? c.secondary.withValues(alpha: 0.5)
                : null,
            borderRadius: BorderRadius.circular(ec.radii.md),
          ),
          child: Row(
            spacing: 8,
            children: [
              AnimatedRotation(
                turns: open ? 0.25 : 0,
                duration: EcMotion.of(context, EcMotion.colors),
                child: Icon(
                  LucideIcons.chevronRight,
                  size: 12,
                  color: c.mutedForeground,
                ),
              ),
              Icon(_icons[group], size: 12, color: c.mutedForeground),
              Flexible(
                child: Text(
                  context.t(group.labelKey).toUpperCase(),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: ecText(
                    12,
                    weight: 600,
                    tracking: EcTailwind.trackingWide,
                    color: c.mutedForeground,
                  ),
                ),
              ),
              Text(
                '$count',
                style: ecText(
                  10,
                  color: c.mutedForeground,
                  features: EcType.tabular,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Loading extends StatelessWidget {
  const _Loading();

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        spacing: 16,
        children: [
          Spinner(size: 48, color: c.primary),
          Text(
            context.t('media.grid.loadingTitle'),
            style: ecText(14, mono: true, tracking: 0.05, color: c.foreground),
          ),
        ],
      ),
    );
  }
}

/// The empty library: a dashed box that imports, or adds a URL when the
/// host turned local files off.
class _Empty extends StatelessWidget {
  const _Empty({required this.local, required this.url});

  final bool local;
  final bool url;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final hasProject = context.engine.project.value != null;
    final VoidCallback? onPressed = !hasProject
        ? null
        : local
        ? () => importMedia(context)
        : url
        ? () => showImportUrlDialog(context)
        : null;
    final hint = local
        ? context.t('media.grid.emptyHint')
        : url
        ? context.t('media.urlMedia.streamDescription')
        : null;
    final action = local
        ? context.t('media.grid.importButton')
        : url
        ? context.t('media.urlMedia.streamTitle')
        : null;
    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 48),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 448),
          child: EcPressable(
            onPressed: onPressed,
            sink: false,
            borderRadius: BorderRadius.circular(ec.radii.xl),
            semanticLabel: action,
            builder: (context, interaction) => SignalBuilder(
              builder: (context) {
                final hot = interaction.hovered.value && onPressed != null;
                return CustomPaint(
                  painter: _Dashed(
                    color: hot
                        ? c.primary.withValues(alpha: 0.6)
                        : c.border.withValues(alpha: 0.8),
                    radius: ec.radii.xl,
                  ),
                  child: Container(
                    padding: const EdgeInsets.all(24),
                    decoration: BoxDecoration(
                      color: hot ? c.secondary.withValues(alpha: 0.4) : null,
                      borderRadius: BorderRadius.circular(ec.radii.xl),
                    ),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        CustomPaint(
                          painter: _Dashed(
                            color: c.border,
                            radius: 40,
                            width: 2,
                          ),
                          child: Container(
                            width: 80,
                            height: 80,
                            decoration: BoxDecoration(
                              color: c.secondary,
                              shape: BoxShape.circle,
                            ),
                            child: Icon(
                              local ? LucideIcons.upload : LucideIcons.link,
                              size: 40,
                              color: c.mutedForeground,
                            ),
                          ),
                        ),
                        const SizedBox(height: 24),
                        Text(
                          context.t('media.grid.emptyTitle'),
                          textAlign: TextAlign.center,
                          style: ecText(
                            16,
                            weight: 700,
                            tracking: EcTailwind.trackingWide,
                            color: c.foreground,
                          ),
                        ),
                        if (hint != null) ...[
                          const SizedBox(height: 8),
                          Text(
                            hint,
                            textAlign: TextAlign.center,
                            style: ecText(
                              14,
                              weight: 300,
                              color: c.mutedForeground,
                            ),
                          ),
                        ],
                        if (action != null) ...[
                          const SizedBox(height: 16),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 6,
                            ),
                            decoration: BoxDecoration(
                              color: c.primary,
                              borderRadius: BorderRadius.circular(ec.radii.md),
                            ),
                            child: Text(
                              action,
                              style: ecText(
                                14,
                                weight: 500,
                                color: c.primaryForeground,
                              ),
                            ),
                          ),
                        ],
                        if (local) ...[
                          const SizedBox(height: 16),
                          Wrap(
                            alignment: WrapAlignment.center,
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              for (final extension in mediaExtensions)
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                    vertical: 2,
                                  ),
                                  decoration: BoxDecoration(
                                    color: c.secondary,
                                    borderRadius: BorderRadius.circular(
                                      EcRadii.rounded,
                                    ),
                                    border: Border.all(color: c.border),
                                  ),
                                  child: Text(
                                    formatLabel(extension),
                                    style: ecText(
                                      12,
                                      mono: true,
                                      color: c.mutedForeground,
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ],
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        ),
      ),
    );
  }
}

/// `border border-dashed`, as CSS dashes it.
class _Dashed extends CustomPainter {
  const _Dashed({required this.color, required this.radius, this.width = 1});

  final Color color;
  final double radius;
  final double width;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = width;
    final path = Path()
      ..addRRect(
        RRect.fromRectAndRadius(
          (Offset.zero & size).deflate(width / 2),
          Radius.circular(radius),
        ),
      );
    final dash = width * 3;
    for (final metric in path.computeMetrics()) {
      for (var d = 0.0; d < metric.length; d += dash * 2) {
        canvas.drawPath(metric.extractPath(d, d + dash), paint);
      }
    }
  }

  @override
  bool shouldRepaint(_Dashed old) =>
      old.color != color || old.radius != radius || old.width != width;
}
