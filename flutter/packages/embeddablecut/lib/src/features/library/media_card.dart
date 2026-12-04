// SPDX-License-Identifier: MIT
//
// media-card-internal.svelte: a media item as a grid card or a list row,
// with its thumbnail, type and duration badges, and the states the web
// draws (preparing, missing, proxy, analysing, streaming, transcribing).
//
// A pointer clicks to select (Ctrl/Cmd toggles, Shift extends), double
// clicks to add at the playhead and right-clicks for the menu. A finger
// taps to add at the playhead, or to toggle once something is selected,
// and holds for the menu, which selects what it's held on.

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../i18n/strings.dart';
import '../../models/project.dart';
import '../../widgets/kit.dart';
import '../timeline/timeline_surface.dart' show TimelineMediaDraggable;
import 'library_models.dart';
import 'library_service.dart';
import 'library_widgets.dart';
import 'media_actions.dart';

class MediaCard extends StatelessWidget {
  const MediaCard({
    super.key,
    required this.media,
    required this.list,
    required this.ordered,
  });

  final MediaAsset media;
  final bool list;

  /// The ids in view, in order, for a Shift-click's range.
  final List<String> ordered;

  void _tap(BuildContext context, LibraryService library) {
    final touch = context.density.isTouch;
    final keys = HardwareKeyboard.instance;
    if (touch) {
      if (library.selection.value.isNotEmpty) {
        library.select(media.id, toggle: true);
        if (library.selection.value.isEmpty) library.anchor = null;
      } else {
        HapticFeedback.selectionClick();
        addToTimeline(context, [media.id]);
      }
      return;
    }
    // A double click adds, as the web's opens the source monitor; told apart
    // here so a single click selects at once, not after the double-click
    // timeout.
    final now = DateTime.now();
    final last = library.lastClick;
    library.lastClick = (media.id, now);
    if (last != null &&
        last.$1 == media.id &&
        now.difference(last.$2) < kDoubleTapTimeout) {
      library.lastClick = null;
      addToTimeline(context, library.targets(media.id));
      return;
    }
    if (keys.isShiftPressed && library.anchor != null) {
      final range = rangeSelection(ordered, library.anchor, media.id);
      library.select(
        media.id,
        range: keys.isControlPressed || keys.isMetaPressed
            ? {...library.selection.value, ...range}.toList()
            : range,
      );
    } else {
      library.select(
        media.id,
        toggle: keys.isControlPressed || keys.isMetaPressed,
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final library = context.services<LibraryService>();
    final engine = context.engine;
    return SignalBuilder(
      builder: (context) {
        final flags = library.flags.value[media.id] ?? MediaFlags.none;
        final importing = engine.importingIds.value.contains(media.id);
        final preparing = importing || flags.preparing;
        final broken = engine.brokenMediaIds.value.contains(media.id);
        final selected = library.selection.value.contains(media.id);
        final state = _CardState(
          media: media,
          kind: MediaKind.of(media.mimeType),
          flags: flags,
          importing: importing,
          preparing: preparing,
          broken: broken,
          selected: selected,
          proxy: engine.proxyStatus.value[media.id] as String?,
          transcript: engine.transcriptStatus.value[media.id] as String?,
        );
        final body = list ? _ListRow(state) : _GridCard(state);
        if (preparing) return body;
        List<EcMenuEntry> menu() {
          // As the web's menu opening does: it acts on what it's opened on.
          if (!library.selection.value.contains(media.id)) {
            library.select(media.id);
          }
          return mediaMenu(context, media, broken: broken);
        }

        // Onto the timeline, as the web's cards drag: the selection when
        // this card is in it, else this card. On touch the long press that
        // picks it up opens the menu when released in place.
        final dragged = [
          for (final id in library.targets(media.id)) ?engine.media.value[id],
        ];
        final colors = context.ec.colors;
        return TimelineMediaDraggable(
          media: dragged.isEmpty ? [media] : dragged,
          onHold: (global) => EcContextMenu.openAt(context, global, menu()),
          // Drawn in the app's overlay, outside the editor: it brings the
          // editor's scope and theme along.
          feedback: EditorScope(
            controller: context.editor,
            child: Theme(
              data: Theme.of(context),
              child: Opacity(
                opacity: 0.9,
                child: SizedBox(
                  width: 160,
                  height: 90,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      border: Border.all(color: colors.primary, width: 2),
                      borderRadius: BorderRadius.circular(context.ec.radii.md),
                    ),
                    child: _GridCard(state),
                  ),
                ),
              ),
            ),
          ),
          child: EcContextMenu(
            longPress: false,
            entries: menu,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => _tap(context, library),
              child: body,
            ),
          ),
        );
      },
    );
  }
}

class _CardState {
  const _CardState({
    required this.media,
    required this.kind,
    required this.flags,
    required this.importing,
    required this.preparing,
    required this.broken,
    required this.selected,
    required this.proxy,
    required this.transcript,
  });

  final MediaAsset media;
  final MediaKind kind;
  final MediaFlags flags;
  final bool importing;
  final bool preparing;
  final bool broken;
  final bool selected;
  final String? proxy;
  final String? transcript;

  bool get transcribing =>
      transcript == 'transcribing' || transcript == 'queued';
  bool get showDuration => kind.timed && media.duration > 0;
}

IconData _kindIcon(MediaKind kind) => switch (kind) {
  MediaKind.audio => LucideIcons.fileAudio,
  MediaKind.image => LucideIcons.image,
  MediaKind.lottie => LucideIcons.fileJson,
  _ => LucideIcons.video,
};

/// The large type icon a card shows without a thumbnail.
Widget _bigIcon(BuildContext context, MediaKind kind) => Icon(
  _kindIcon(kind),
  size: 20,
  color: switch (kind) {
    MediaKind.video => context.ec.colors.primary,
    MediaKind.audio => TwColors.green500,
    MediaKind.image => TwColors.blue500,
    MediaKind.lottie => TwColors.purple500,
    MediaKind.unknown => context.ec.colors.mutedForeground,
  },
);

/// The thumbnail, `object-contain`, decoded at the size it's drawn.
class MediaThumbnail extends StatelessWidget {
  const MediaThumbnail({super.key, required this.media, this.fallback});

  final MediaAsset media;
  final Widget? fallback;

  @override
  Widget build(BuildContext context) {
    final file = context.services<LibraryService>().thumbnail(media);
    return LayoutBuilder(
      builder: (context, constraints) => SignalBuilder(
        builder: (context) {
          final thumbnail = file.value;
          if (thumbnail == null) {
            return Center(
              child:
                  fallback ?? _bigIcon(context, MediaKind.of(media.mimeType)),
            );
          }
          final ratio = MediaQuery.devicePixelRatioOf(context);
          final width = constraints.maxWidth.isFinite
              ? (constraints.maxWidth * ratio).round()
              : null;
          return Image(
            image: ResizeImage.resizeIfNeeded(
              width,
              null,
              FileImage(thumbnail),
            ),
            fit: BoxFit.contain,
            gaplessPlayback: true,
            filterQuality: FilterQuality.medium,
            errorBuilder: (context, _, _) => Center(
              child:
                  fallback ?? _bigIcon(context, MediaKind.of(media.mimeType)),
            ),
          );
        },
      ),
    );
  }
}

/// `p-0.5 rounded` with a 10px icon: the corner badges.
class _Badge extends StatelessWidget {
  const _Badge({
    required this.color,
    required this.foreground,
    this.icon,
    this.child,
    this.padding = 2,
    this.tooltip,
  });

  final Color color;
  final Color foreground;
  final IconData? icon;
  final Widget? child;
  final double padding;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    Widget badge = Container(
      padding: EdgeInsets.all(padding),
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(EcRadii.rounded),
      ),
      child:
          child ?? Icon(icon, size: padding > 2 ? 12 : 10, color: foreground),
    );
    if (tooltip != null) {
      badge = Semantics(label: tooltip, child: badge);
    }
    return badge;
  }
}

List<Widget> _statusBadges(
  BuildContext context,
  _CardState s, {
  bool small = false,
}) {
  final c = context.ec.colors;
  final media = s.media;
  if (s.broken) {
    return [
      _Badge(
        color: c.destructive.withValues(alpha: 0.9),
        foreground: c.destructiveForeground,
        icon: LucideIcons.link2Off,
        padding: small ? 2 : 4,
      ),
    ];
  }
  return [
    if (s.proxy == 'generating')
      _Badge(
        color: TwColors.green500.withValues(alpha: 0.9),
        foreground: TwColors.black,
        child: const Spinner(size: 10, color: TwColors.black),
      ),
    if (s.flags.tagging)
      _Badge(
        color: TwColors.purple500.withValues(alpha: 0.9),
        foreground: TwColors.white,
        tooltip: context.t('media.card.analyzingWithAI'),
        child: const Spinner(size: 10, color: TwColors.white),
      ),
    if (s.proxy == 'ready')
      _Badge(
        color: TwColors.green500.withValues(alpha: 0.9),
        foreground: TwColors.black,
        icon: LucideIcons.zap,
      ),
    if (!small && s.flags.captions > 0)
      _Badge(
        color: TwColors.purple500.withValues(alpha: 0.9),
        foreground: TwColors.white,
        icon: LucideIcons.sparkles,
        tooltip: context.t('media.card.aiCaptionsCount'),
      ),
    // Device files are served as URLs too; only remote media streams.
    if (s.flags.storage == 'url' &&
        !'${(media.json['remote'] as Map?)?['key']}'.startsWith('device:'))
      _Badge(
        color: TwColors.black.withValues(alpha: 0.6),
        foreground: TwColors.white,
        icon: LucideIcons.globe,
        tooltip: context.t('media.urlMedia.streamsFromUrl'),
      ),
    if (s.flags.storage == 'memory')
      _Badge(
        color: TwColors.black.withValues(alpha: 0.6),
        foreground: TwColors.white,
        icon: LucideIcons.cloudUpload,
        tooltip: context.t('media.memoryMedia.notUploaded'),
      ),
  ];
}

/// `absolute inset-x-0 bottom-0 h-1 bg-black/25`, filled `bg-blue-500`.
Widget? _transcriptBar(_CardState s) {
  final percent = s.flags.transcriptPercent;
  if (s.broken || s.preparing || !s.transcribing || percent == null) {
    return null;
  }
  return Positioned(
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    child: ColoredBox(
      color: TwColors.black.withValues(alpha: 0.25),
      child: FractionallySizedBox(
        alignment: Alignment.centerLeft,
        widthFactor: (percent / 100).clamp(0.0, 1.0),
        child: const ColoredBox(color: TwColors.blue500),
      ),
    ),
  );
}

class _GridCard extends StatefulWidget {
  const _GridCard(this.s);

  final _CardState s;

  @override
  State<_GridCard> createState() => _GridCardState();
}

class _GridCardState extends State<_GridCard> {
  final hovered = signal(false);

  _CardState get s => widget.s;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final strip = LinearGradient(colors: [c.secondary, c.muted, c.secondary]);
    final edge = LinearGradient(
      begin: Alignment.topCenter,
      end: Alignment.bottomCenter,
      colors: [c.border, c.muted, c.border],
    );
    return MouseRegion(
      cursor: s.preparing ? MouseCursor.defer : SystemMouseCursors.click,
      onEnter: (_) => hovered.value = true,
      onExit: (_) => hovered.value = false,
      child: SignalBuilder(
        builder: (context) {
          final lit = hovered.value && !s.preparing;
          return AspectRatio(
            aspectRatio: 1,
            child: AnimatedContainer(
              duration: EcMotion.of(context, EcMotion.colors),
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                color: c.panelBg,
                borderRadius: BorderRadius.circular(ec.radii.lg),
                border: Border.all(
                  width: 2,
                  color: s.selected
                      ? c.primary
                      : lit
                      ? c.primary.withValues(alpha: 0.5)
                      : c.border,
                ),
                boxShadow: [
                  if (s.selected)
                    BoxShadow(
                      color: c.primary.withValues(alpha: 0.2),
                      spreadRadius: 2,
                    )
                  else if (lit) ...[
                    BoxShadow(
                      color: c.primary.withValues(alpha: 0.1),
                      blurRadius: 15,
                      offset: const Offset(0, 10),
                      spreadRadius: -3,
                    ),
                  ],
                ],
              ),
              child: Stack(
                children: [
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Expanded(
                        child: ColoredBox(
                          color: c.secondary,
                          child: Stack(
                            fit: StackFit.expand,
                            children: [
                              AnimatedScale(
                                scale: lit ? 1.05 : 1,
                                duration: EcMotion.of(
                                  context,
                                  const Duration(milliseconds: 500),
                                ),
                                child: MediaThumbnail(
                                  media: s.media,
                                  fallback: DecoratedBox(
                                    decoration: BoxDecoration(
                                      gradient: LinearGradient(
                                        begin: Alignment.topLeft,
                                        end: Alignment.bottomRight,
                                        colors: [c.secondary, c.panelBg],
                                      ),
                                    ),
                                    child: SizedBox.expand(
                                      child: Center(
                                        child: _bigIcon(context, s.kind),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                              if (s.selected && !s.preparing)
                                ColoredBox(
                                  color: c.primary.withValues(alpha: 0.1),
                                ),
                              if (s.preparing)
                                ColoredBox(
                                  color: TwColors.black.withValues(alpha: 0.6),
                                  child: Column(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    spacing: 8,
                                    children: [
                                      const Spinner(
                                        size: 24,
                                        color: TwColors.white,
                                      ),
                                      Text(
                                        context
                                            .t('media.card.preparing')
                                            .toUpperCase(),
                                        style: ecText(
                                          9,
                                          tracking: EcTailwind.trackingWider,
                                          color: TwColors.white.withValues(
                                            alpha: 0.6,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              if (!s.preparing)
                                Positioned(
                                  top: 4,
                                  right: 4,
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.end,
                                    spacing: 2,
                                    children: _statusBadges(context, s),
                                  ),
                                ),
                              if (!s.preparing)
                                Positioned(
                                  left: 0,
                                  right: 0,
                                  bottom: 0,
                                  child: Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 4,
                                    ),
                                    decoration: BoxDecoration(
                                      gradient: LinearGradient(
                                        begin: Alignment.bottomCenter,
                                        end: Alignment.topCenter,
                                        colors: [
                                          TwColors.black.withValues(alpha: 0.6),
                                          TwColors.black.withValues(alpha: 0),
                                        ],
                                      ),
                                    ),
                                    child: Row(
                                      mainAxisAlignment:
                                          MainAxisAlignment.spaceBetween,
                                      children: [
                                        _Badge(
                                          color: c.primary.withValues(
                                            alpha: 0.9,
                                          ),
                                          foreground: c.primaryForeground,
                                          icon: _kindIcon(s.kind),
                                        ),
                                        if (s.showDuration)
                                          _Duration(s.media.duration),
                                      ],
                                    ),
                                  ),
                                ),
                              ?_transcriptBar(s),
                            ],
                          ),
                        ),
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 6,
                          vertical: 4,
                        ),
                        color: c.panelBg.withValues(alpha: 0.5),
                        child: Text(
                          s.media.fileName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: ecText(
                            10,
                            weight: 500,
                            color: lit ? c.primary : c.foreground,
                          ),
                        ),
                      ),
                    ],
                  ),
                  // The film strip's perforations and edges.
                  Positioned(
                    top: 0,
                    left: 0,
                    right: 0,
                    height: 4,
                    child: DecoratedBox(
                      decoration: BoxDecoration(gradient: strip),
                    ),
                  ),
                  Positioned(
                    bottom: 0,
                    left: 0,
                    right: 0,
                    height: 4,
                    child: DecoratedBox(
                      decoration: BoxDecoration(gradient: strip),
                    ),
                  ),
                  for (final side in [true, false])
                    Positioned(
                      top: 0,
                      bottom: 0,
                      left: side ? 0 : null,
                      right: side ? null : 0,
                      width: 2,
                      child: Opacity(
                        opacity: 0.5,
                        child: DecoratedBox(
                          decoration: BoxDecoration(gradient: edge),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

/// `px-1 py-0.5 bg-black/70 border border-white/20 rounded text-[8px]
/// font-mono text-white`.
class _Duration extends StatelessWidget {
  const _Duration(this.seconds);

  final double seconds;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
    decoration: BoxDecoration(
      color: TwColors.black.withValues(alpha: 0.7),
      borderRadius: BorderRadius.circular(EcRadii.rounded),
      border: Border.all(color: TwColors.white.withValues(alpha: 0.2)),
    ),
    child: Text(
      formatDuration(seconds),
      style: ecText(
        8,
        mono: true,
        color: TwColors.white,
        features: EcType.tabular,
      ),
    ),
  );
}

class _ListRow extends StatefulWidget {
  const _ListRow(this.s);

  final _CardState s;

  @override
  State<_ListRow> createState() => _ListRowState();
}

class _ListRowState extends State<_ListRow> {
  final hovered = signal(false);

  _CardState get s => widget.s;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final touch = context.density.isTouch;
    return MouseRegion(
      cursor: s.preparing ? MouseCursor.defer : SystemMouseCursors.click,
      onEnter: (_) => hovered.value = true,
      onExit: (_) => hovered.value = false,
      child: SignalBuilder(
        builder: (context) => Opacity(
          opacity: s.preparing ? 0.8 : 1,
          child: Container(
            padding: EdgeInsets.symmetric(
              horizontal: 8,
              vertical: touch ? 4 : 4,
            ),
            constraints: BoxConstraints(minHeight: touch ? 52 : 0),
            decoration: BoxDecoration(
              color: c.panelBg,
              borderRadius: BorderRadius.circular(EcRadii.rounded),
              border: Border.all(
                color: s.selected
                    ? c.primary
                    : hovered.value
                    ? c.primary.withValues(alpha: 0.5)
                    : c.border,
              ),
              boxShadow: [
                if (s.selected)
                  BoxShadow(
                    color: c.primary.withValues(alpha: 0.2),
                    spreadRadius: 1,
                  ),
              ],
            ),
            child: Row(
              spacing: 8,
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(EcRadii.rounded),
                  child: SizedBox(
                    width: 48,
                    height: 36,
                    child: ColoredBox(
                      color: c.secondary,
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          MediaThumbnail(media: s.media),
                          if (s.preparing)
                            ColoredBox(
                              color: TwColors.black.withValues(alpha: 0.6),
                              child: const Center(
                                child: Spinner(size: 16, color: TwColors.white),
                              ),
                            ),
                          if (!s.preparing) ...[
                            for (final (i, badge) in _statusBadges(
                              context,
                              s,
                              small: true,
                            ).take(1).indexed)
                              Positioned(
                                top: 2,
                                right: 2 + i * 14.0,
                                child: badge,
                              ),
                          ],
                          ?_transcriptBar(s),
                        ],
                      ),
                    ),
                  ),
                ),
                Expanded(
                  child: Row(
                    spacing: 6,
                    children: [
                      if (s.importing)
                        Text(
                          context.t('media.card.preparing'),
                          style: ecText(10, color: c.mutedForeground),
                        )
                      else ...[
                        _Badge(
                          color: c.primary.withValues(alpha: 0.9),
                          foreground: c.primaryForeground,
                          icon: _kindIcon(s.kind),
                        ),
                        Flexible(
                          child: Text(
                            s.media.fileName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: EcType.xs.copyWith(
                              color: c.foreground,
                              fontWeight: FontWeight.w500,
                              fontVariations: const [
                                FontVariation('wght', 500),
                              ],
                            ),
                          ),
                        ),
                        if (s.showDuration)
                          Text(
                            formatDuration(s.media.duration),
                            style: ecText(10, color: c.mutedForeground),
                          ),
                      ],
                    ],
                  ),
                ),
                if (!s.preparing)
                  Builder(
                    builder: (anchor) => EcIconButton(
                      icon: LucideIcons.info,
                      label: anchor.t('media.info.mediaInfo'),
                      dimension: touch ? 36 : 22,
                      iconSize: 12,
                      onPressed: () => showMediaInfo(anchor, s.media),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
