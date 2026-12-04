// SPDX-License-Identifier: MIT
//
// lottie-browser-panel.svelte: LottieFiles' free animations, searched or by
// feed, a page at a time, each added to the media library with a tap. The
// engine's own store fetches and imports them; GIF previews animate here.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../i18n/strings.dart';
import '../../models/timeline.dart';
import '../../widgets/kit.dart';
import 'library_service.dart';
import 'library_widgets.dart';

class StickersPanel extends StatefulWidget {
  const StickersPanel({super.key});

  @override
  State<StickersPanel> createState() => _StickersPanelState();
}

class _StickersPanelState extends State<StickersPanel> {
  final _input = signal('');
  final _scroll = ScrollController();
  Timer? _debounce;
  var _page = -1;

  LibraryService get _library => context.services<LibraryService>();

  @override
  void initState() {
    super.initState();
    _input.value = '${_library.stickers.value['query'] ?? ''}';
    // The store loads from page 1 on first open and whenever the feed or
    // query changes, as the web panel's effect does; it keeps its page while
    // the tab is closed, as the web keeps the panel mounted.
    if (_library.stickers.value['hasFetched'] != true) {
      unawaited(_send('refresh'));
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _send(String action, [Object? value]) async {
    try {
      await _library.call('library.stickers', {
        'action': action,
        'value': value,
      });
    } catch (_) {
      // The store reports its own errors in its state.
    }
  }

  void _search(String value) {
    _input.value = value;
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () async {
      await _send('query', value.trim());
      await _send('refresh');
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return SignalBuilder(
      builder: (context) {
        final s = _library.stickers.value;
        final items = [
          for (final item in (s['items'] as List?) ?? const []) item as Json,
        ];
        final status = s['status'] as String? ?? 'idle';
        final loading = status == 'loading';
        final fetched = s['hasFetched'] == true;
        final total = (s['totalCount'] as num?)?.toInt() ?? 0;
        final pageSize = (s['pageSize'] as num?)?.toInt() ?? 24;
        final page = (s['page'] as num?)?.toInt() ?? 0;
        final pages = total == 0 ? 1 : (total / pageSize).ceil();
        final searching = _input.value.trim().isNotEmpty;
        Set<String> ids(String key) => {
          for (final id in (s[key] as List?) ?? const []) '$id',
        };
        final importing = ids('importingIds');
        final imported = ids('importedIds');
        final failed = ids('failedIds');
        if (page != _page) {
          _page = page;
          if (_scroll.hasClients) _scroll.jumpTo(0);
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                border: Border(bottom: BorderSide(color: c.border)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 8,
                children: [
                  SearchField(
                    value: _input.value,
                    filled: false,
                    placeholder: context.t('lottieBrowser.searchPlaceholder'),
                    onChanged: _search,
                  ),
                  if (!searching)
                    Row(
                      spacing: 4,
                      children: [
                        for (final category in const [
                          'featured',
                          'popular',
                          'recent',
                        ])
                          _Pill(
                            label: context.t(
                              'lottieBrowser.categories.$category',
                            ),
                            on: s['category'] == category,
                            onPressed: () async {
                              await _send('category', category);
                              await _send('refresh');
                            },
                          ),
                      ],
                    ),
                ],
              ),
            ),
            Expanded(
              child: ListView(
                controller: _scroll,
                padding: const EdgeInsets.all(12),
                children: [
                  if ((loading || !fetched) && items.isEmpty)
                    const SizedBox(
                      height: 96,
                      child: Center(child: Spinner(size: 20)),
                    ),
                  if (status == 'error')
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Column(
                        spacing: 8,
                        children: [
                          Text(
                            s['error'] as String? ??
                                context.t('lottieBrowser.error'),
                            textAlign: TextAlign.center,
                            style: EcType.xs.copyWith(color: c.mutedForeground),
                          ),
                          EcButton(
                            label: context.t('lottieBrowser.retry'),
                            variant: EcButtonVariant.secondary,
                            size: EcButtonSize.sm,
                            onPressed: () => _send('refresh'),
                          ),
                        ],
                      ),
                    ),
                  if (fetched && status == 'idle' && total == 0)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Text(
                        context.t('lottieBrowser.empty'),
                        textAlign: TextAlign.center,
                        style: EcType.xs.copyWith(color: c.mutedForeground),
                      ),
                    ),
                  if (items.isNotEmpty && status != 'error')
                    AnimatedOpacity(
                      opacity: loading ? 0.6 : 1,
                      duration: EcMotion.of(context, EcMotion.colors),
                      child: TileGrid(
                        columns: 2,
                        gap: 12,
                        maxTileWidth: 160,
                        children: [
                          for (final item in items)
                            _StickerCard(
                              animation: item,
                              importing: importing.contains('${item['id']}'),
                              imported: imported.contains('${item['id']}'),
                              failed: failed.contains('${item['id']}'),
                              onImport: () => _send('import', item['id']),
                            ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
            if (status != 'error' && pages > 1)
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: c.border)),
                ),
                child: Row(
                  children: [
                    EcIconButton(
                      icon: LucideIcons.chevronLeft,
                      label: context.t('lottieBrowser.previous'),
                      dimension: context.density.isTouch ? 36 : 24,
                      onPressed: page > 0 && !loading
                          ? () => _send('page', page - 1)
                          : null,
                    ),
                    Expanded(
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        spacing: 6,
                        children: [
                          if (loading) const Spinner(size: 12),
                          _PageField(
                            page: page + 1,
                            pages: pages,
                            label: context.t('lottieBrowser.goToPage'),
                            onSubmit: (value) => _send('page', value - 1),
                          ),
                          Text(
                            context.t(
                              'lottieBrowser.ofTotal',
                              params: {'total': pages},
                            ),
                            style: ecText(
                              11,
                              color: c.mutedForeground,
                              features: EcType.tabular,
                            ),
                          ),
                        ],
                      ),
                    ),
                    EcIconButton(
                      icon: LucideIcons.chevronRight,
                      label: context.t('lottieBrowser.next'),
                      dimension: context.density.isTouch ? 36 : 24,
                      onPressed: page < pages - 1 && !loading
                          ? () => _send('page', page + 1)
                          : null,
                    ),
                  ],
                ),
              ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                border: Border(top: BorderSide(color: c.border)),
              ),
              child: Text(
                context
                    .t('lottieBrowser.attributionNote')
                    .replaceAll(RegExp('</?license>'), ''),
                style: ecText(10, height: 1.25, color: c.mutedForeground),
              ),
            ),
          ],
        );
      },
    );
  }
}

/// `rounded-md px-2 py-1 text-[11px] font-medium capitalize`.
class _Pill extends StatelessWidget {
  const _Pill({required this.label, required this.on, required this.onPressed});

  final String label;
  final bool on;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return EcPressable(
      onPressed: onPressed,
      toggled: on,
      borderRadius: BorderRadius.circular(ec.radii.md),
      semanticLabel: label,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) => Container(
          padding: EdgeInsets.symmetric(
            horizontal: 8,
            vertical: context.density.isTouch ? 8 : 4,
          ),
          decoration: BoxDecoration(
            color: on
                ? c.primary
                : interaction.hovered.value
                ? c.secondary.withValues(alpha: 0.6)
                : null,
            borderRadius: BorderRadius.circular(ec.radii.md),
          ),
          child: Text(
            label,
            style: ecText(
              11,
              weight: 500,
              color: on
                  ? c.primaryForeground
                  : interaction.hovered.value
                  ? c.foreground
                  : c.mutedForeground,
            ),
          ),
        ),
      ),
    );
  }
}

class _PageField extends StatefulWidget {
  const _PageField({
    required this.page,
    required this.pages,
    required this.label,
    required this.onSubmit,
  });

  final int page;
  final int pages;
  final String label;
  final ValueChanged<int> onSubmit;

  @override
  State<_PageField> createState() => _PageFieldState();
}

class _PageFieldState extends State<_PageField> {
  late final _text = TextEditingController(text: '${widget.page}');

  @override
  void didUpdateWidget(_PageField old) {
    super.didUpdateWidget(old);
    if (old.page != widget.page) _text.text = '${widget.page}';
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _commit() {
    final value = int.tryParse(_text.text);
    if (value != null) {
      final target = value.clamp(1, widget.pages < 1 ? 1 : widget.pages);
      if (target != widget.page) {
        widget.onSubmit(target);
        return;
      }
    }
    _text.text = '${widget.page}';
  }

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final style = ecText(11, color: c.foreground, features: EcType.tabular);
    return Container(
      width: 44,
      height: context.density.isTouch ? 32 : 24,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(EcRadii.rounded),
        border: Border.all(color: c.input),
      ),
      child: Semantics(
        label: widget.label,
        child: TextField(
          controller: _text,
          textAlign: TextAlign.center,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          style: style,
          cursorColor: c.foreground,
          decoration: const InputDecoration.collapsed(hintText: ''),
          onSubmitted: (_) => _commit(),
          onTapOutside: (_) {
            FocusManager.instance.primaryFocus?.unfocus();
            _commit();
          },
        ),
      ),
    );
  }
}

class _StickerCard extends StatelessWidget {
  const _StickerCard({
    required this.animation,
    required this.importing,
    required this.imported,
    required this.failed,
    required this.onImport,
  });

  final Json animation;
  final bool importing;
  final bool imported;
  final bool failed;
  final VoidCallback onImport;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final disabled = importing || imported;
    final gif = animation['gifUrl'] as String?;
    final background = animation['bgColor'] as String?;
    Color? fill;
    try {
      fill = background == null ? null : parseCssColor(background);
    } on FormatException {
      fill = null;
    }
    final action = imported
        ? context.t('lottieBrowser.added')
        : failed
        ? context.t('lottieBrowser.importFailed')
        : context.t('lottieBrowser.addToMedia');
    final author = animation['author'] as String?;
    final radius = BorderRadius.circular(ec.radii.lg);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 4,
      children: [
        EcTooltip(
          message: action,
          child: EcPressable(
            onPressed: disabled ? null : onImport,
            borderRadius: radius,
            semanticLabel: action,
            builder: (context, interaction) => SignalBuilder(
              builder: (context) {
                final hot = interaction.hovered.value && !disabled;
                return AspectRatio(
                  aspectRatio: 1,
                  child: Container(
                    clipBehavior: Clip.antiAlias,
                    decoration: BoxDecoration(
                      color: fill,
                      borderRadius: radius,
                      border: Border.all(
                        color: failed
                            ? c.destructive.withValues(alpha: 0.7)
                            : hot
                            ? c.primary.withValues(alpha: 0.6)
                            : c.border,
                      ),
                    ),
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        if (gif != null)
                          Image.network(
                            gif,
                            fit: BoxFit.contain,
                            gaplessPlayback: true,
                            errorBuilder: (context, _, _) => Icon(
                              LucideIcons.film,
                              size: 24,
                              color: c.mutedForeground,
                            ),
                          )
                        else
                          Icon(
                            LucideIcons.film,
                            size: 24,
                            color: c.mutedForeground,
                          ),
                        if (!disabled && !failed && hot)
                          ColoredBox(
                            color: TwColors.black.withValues(alpha: 0.4),
                            child: const Icon(
                              LucideIcons.plus,
                              size: 24,
                              color: TwColors.white,
                            ),
                          ),
                        if (failed && !importing)
                          ColoredBox(
                            color: c.destructive.withValues(alpha: 0.3),
                            child: const Icon(
                              LucideIcons.rotateCcw,
                              size: 20,
                              color: TwColors.white,
                            ),
                          ),
                        if (importing)
                          ColoredBox(
                            color: TwColors.black.withValues(alpha: 0.4),
                            child: const Center(
                              child: Spinner(size: 20, color: TwColors.white),
                            ),
                          ),
                        if (imported)
                          Positioned(
                            top: 4,
                            right: 4,
                            child: Container(
                              padding: const EdgeInsets.all(2),
                              decoration: BoxDecoration(
                                color: c.primary,
                                shape: BoxShape.circle,
                              ),
                              child: Icon(
                                LucideIcons.check,
                                size: 12,
                                color: c.primaryForeground,
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                animation['name'] as String? ?? '',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: ecText(11, weight: 500, color: c.foreground),
              ),
              if (author != null && author.isNotEmpty)
                Text(
                  context.t('lottieBrowser.by', params: {'author': author}),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: ecText(10, color: c.mutedForeground),
                ),
            ],
          ),
        ),
      ],
    );
  }
}
