// SPDX-License-Identifier: MIT
//
// What the media library does to its items: importing (the platform's
// picker, then `controller.addFiles`), URLs, adding at the playhead,
// relinking, proxies, transcripts and deleting, and the card's menu, gated
// by `media.*` and `ai.*` as the web's is.

import 'dart:async';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../controller.dart';
import '../../editor_scope.dart';
import '../../engine/bridge_client.dart';
import '../../engine/device_files.dart';
import '../../engine/engine_host.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../models/project.dart';
import '../../models/timeline.dart';
import '../../widgets/kit.dart';
import 'library_models.dart';
import 'library_service.dart';
import 'library_widgets.dart';

/// Phones and tablets pick from the photo library; desktops from files.
bool get pickerPrefersGallery => Platform.isAndroid || Platform.isIOS;

LibraryService _library(BuildContext context) =>
    context.services<LibraryService>();

/// Picks files and adds them: photos and videos from the gallery on a phone
/// ([gallery]), any media from the files app or a desktop's dialog
/// otherwise, copied in or linked per [mode].
Future<void> importMedia(
  BuildContext context, {
  bool? gallery,
  ImportMode? mode,
}) async {
  final editor = context.editor;
  final library = _library(context);
  // Read now: the context may be gone once the picker returns.
  final strings = context.services<EditorStrings>();
  final List<PlatformFile> picked;
  try {
    picked = (gallery ?? pickerPrefersGallery)
        ? await FilePicker.pickFiles(type: FileType.media)
        : await FilePicker.pickFiles(
            type: FileType.custom,
            allowedExtensions: mediaExtensions,
          );
  } catch (error) {
    library.toast('$error', type: EcToastType.error);
    return;
  }
  final files = [
    for (final file in picked)
      if (file.path case final path?) File(path),
  ];
  if (files.isEmpty) return;
  final List<AddedMedia> added;
  try {
    added = await editor.addFiles(files, mode: mode);
  } on BridgeException catch (error) {
    library.toast(error.message, type: EcToastType.error);
    return;
  }
  final failed = added.where((result) => result.asset == null).toList();
  if (failed.isEmpty) return;
  library.toast(
    strings.t('media.library.importFailed', count: failed.length),
    type: EcToastType.error,
  );
  for (final result in failed) {
    if (result.error case final message?) {
      library.toast(message, type: EcToastType.error);
    }
  }
}

/// Adds [mediaIds] at the playhead, one after another, as a drop on the
/// preview places them.
Future<void> addToTimeline(BuildContext context, List<String> mediaIds) async {
  final library = _library(context);
  try {
    library.notify(
      await library.call('library.addMedia', {'mediaIds': mediaIds}) as Json?,
    );
  } on BridgeException catch (error) {
    library.toast(error.message, type: EcToastType.error);
  }
}

/// Picks the file a missing item now lives at and points it there.
Future<void> relinkMedia(BuildContext context, MediaAsset media) async {
  final library = _library(context);
  final host = context.services<EngineHost>();
  final editor = context.editor;
  try {
    final file = await FilePicker.pickFile(
      type: pickerPrefersGallery ? FileType.any : FileType.custom,
      allowedExtensions: pickerPrefersGallery ? null : mediaExtensions,
    );
    final path = file?.path;
    if (path == null) return;
    final entry = await host.server.files.add(
      File(path),
      mode: editor.importMode,
    );
    await library.call('library.relink', {
      'mediaId': media.id,
      'fileId': entry.id,
    });
  } catch (error) {
    library.toast('$error', type: EcToastType.error);
  }
}

/// Asks, then deletes [mediaIds] and the clips using them.
Future<void> deleteMedia(BuildContext context, List<String> mediaIds) async {
  if (mediaIds.isEmpty) return;
  final library = _library(context);
  final engine = context.engine;
  final impact = await library.call('library.deleteImpact', {
    'mediaIds': mediaIds,
  }) as Json?;
  if (!context.mounted) return;
  final references = (impact?['totalReferenceCount'] as num?)?.toInt() ?? 0;
  final name = engine.media.value[mediaIds.first]?.fileName ?? '';
  final many = mediaIds.length > 1;
  final confirmed = await showEcAlertDialog(
    context: context,
    title: many
        ? context.t(
            'media.deleteDialog.titleMultiple',
            params: {'count': mediaIds.length},
          )
        : context.t('media.deleteDialog.titleSingle'),
    description: [
      many
          ? context.t(
              'media.deleteDialog.bodyMultiple',
              params: {'count': mediaIds.length},
            )
          : context.t('media.deleteDialog.bodySingle', params: {'name': name}),
      if (references > 0) ...[
        '',
        context.t('media.deleteDialog.timelineClipsRemoved'),
        context.t('media.deleteDialog.timelineClipsDetail', count: references),
      ],
    ].join('\n'),
    confirmLabel: references > 0
        ? context.t(
            'media.deleteDialog.confirmWithClips',
            params: {'count': references},
          )
        : context.t('common.delete'),
    cancelLabel: context.t('common.cancel'),
    destructive: true,
  );
  if (!confirmed) return;
  try {
    await library.call('library.deleteMedia', {'mediaIds': mediaIds});
    library.selection.value = [
      for (final id in library.selection.value)
        if (!mediaIds.contains(id)) id,
    ];
  } on BridgeException catch (error) {
    library.toast(error.message, type: EcToastType.error);
  }
}

/// The URL dialog: stream in place, or download into the workspace, as the
/// host's media sources allow.
Future<void> showImportUrlDialog(BuildContext context) async {
  final library = _library(context);
  final canStream = library.urlSource.value;
  final canDownload = library.localSource.value;
  final mode = signal(canStream ? 'stream' : 'download');
  final url = signal('');
  final error = signal<String?>(null);
  final busy = signal(false);
  final text = TextEditingController();

  Future<void> submit(BuildContext dialog) async {
    if (busy.value || url.value.trim().isEmpty) return;
    busy.value = true;
    error.value = null;
    try {
      final failure = await library.call('library.importUrl', {
        'url': url.value.trim(),
        'mode': mode.value,
      });
      if (failure is String && failure.isNotEmpty) {
        error.value = failure;
      } else if (dialog.mounted) {
        Navigator.of(dialog).pop();
      }
    } on BridgeException catch (failure) {
      error.value = failure.message;
    } finally {
      busy.value = false;
    }
  }

  Widget body(BuildContext dialog) => SignalBuilder(
    builder: (dialog) {
      final c = dialog.ec.colors;
      final streaming = mode.value == 'stream';
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        spacing: 16,
        children: [
          if (canStream && canDownload)
            Row(
              spacing: 8,
              children: [
                for (final (value, icon, label, hint) in [
                  (
                    'stream',
                    LucideIcons.globe,
                    dialog.t('media.urlMedia.modeStream'),
                    dialog.t('media.urlMedia.modeStreamHint'),
                  ),
                  (
                    'download',
                    LucideIcons.download,
                    dialog.t('media.urlMedia.modeDownload'),
                    dialog.t('media.urlMedia.modeDownloadHint'),
                  ),
                ])
                  Expanded(
                    child: _ModeChoice(
                      icon: icon,
                      label: label,
                      hint: hint,
                      selected: mode.value == value,
                      onPressed: busy.value
                          ? null
                          : () {
                              mode.value = value;
                              error.value = null;
                            },
                    ),
                  ),
              ],
            ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 8,
            children: [
              EcInput(
                controller: text,
                autofocus: true,
                enabled: !busy.value,
                placeholder: 'https://example.com/video.mp4',
                keyboardType: TextInputType.url,
                textInputAction: TextInputAction.go,
                onChanged: (value) {
                  url.value = value;
                  error.value = null;
                },
                onSubmitted: (_) => submit(dialog),
              ),
              Text(
                streaming
                    ? dialog.t('media.urlMedia.streamHint')
                    : dialog.t('media.library.importFromUrlHint'),
                style: EcType.xs.copyWith(color: c.mutedForeground),
              ),
              if (error.value case final message?)
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 8,
                  ),
                  decoration: BoxDecoration(
                    color: c.destructive.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(dialog.ec.radii.md),
                    border: Border.all(
                      color: c.destructive.withValues(alpha: 0.4),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        dialog.t('media.urlMedia.addFailed'),
                        style: EcType.xs.copyWith(
                          color: c.destructive,
                          fontWeight: FontWeight.w500,
                          fontVariations: const [FontVariation('wght', 500)],
                        ),
                      ),
                      Text(
                        message,
                        style: EcType.xs.copyWith(color: c.destructive),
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

  try {
    await showEcDialog<void>(
      context: context,
      maxWidth: 560,
      title: canStream
          ? context.t('media.urlMedia.streamTitle')
          : context.t('media.library.importFromUrlTitle'),
      description: canStream
          ? context.t('media.urlMedia.streamDescription')
          : context.t('media.library.importFromUrlDescription'),
      body: scoped(context, Builder(builder: body)),
      actions: [
        scoped(
          context,
          Builder(
            builder: (dialog) => SignalBuilder(
              builder: (dialog) => EcButton(
                label: dialog.t('common.cancel'),
                variant: EcButtonVariant.outline,
                onPressed: busy.value ? null : () => Navigator.of(dialog).pop(),
              ),
            ),
          ),
        ),
        scoped(
          context,
          Builder(
            builder: (dialog) => SignalBuilder(
              builder: (dialog) => EcButton(
                icon: busy.value ? LucideIcons.loaderCircle : null,
                label: mode.value == 'stream'
                    ? dialog.t('media.urlMedia.add')
                    : dialog.t('media.library.import'),
                onPressed: url.value.trim().isEmpty || busy.value
                    ? null
                    : () => submit(dialog),
              ),
            ),
          ),
        ),
      ],
    );
  } finally {
    text.dispose();
  }
}

class _ModeChoice extends StatelessWidget {
  const _ModeChoice({
    required this.icon,
    required this.label,
    required this.hint,
    required this.selected,
    required this.onPressed,
  });

  final IconData icon;
  final String label;
  final String hint;
  final bool selected;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final radius = BorderRadius.circular(ec.radii.md);
    return EcDisabled(
      disabled: onPressed == null,
      child: EcPressable(
        onPressed: onPressed,
        borderRadius: radius,
        selected: selected,
        semanticLabel: label,
        builder: (context, interaction) => SignalBuilder(
          builder: (context) => Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              borderRadius: radius,
              color: selected
                  ? c.primary.withValues(alpha: 0.1)
                  : interaction.hovered.value
                  ? c.secondary.withValues(alpha: 0.4)
                  : null,
              border: Border.all(color: selected ? c.primary : c.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 2,
              children: [
                Row(
                  spacing: 6,
                  children: [
                    Icon(icon, size: 14),
                    Text(label, style: ecText(14, weight: 500)),
                  ],
                ),
                Text(hint, style: EcType.xs.copyWith(color: c.mutedForeground)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The values the transcribe dialog starts transcription with.
typedef TranscribeValues = Map<String, Object?>;

/// The transcribe dialog (`TranscribeDialog`): model, quantization,
/// language, and for the media library whether to place captions. A sheet
/// on a phone. Null when dismissed.
Future<TranscribeValues?> showTranscribeDialog(
  BuildContext context, {
  required String fileName,
  required bool hasTranscript,
  bool offerCaptions = true,
}) async {
  final library = _library(context);
  final Json options;
  try {
    options = (await library.call('library.transcriptionOptions'))! as Json;
  } on BridgeException catch (error) {
    library.toast(error.message, type: EcToastType.error);
    return null;
  }
  if (!context.mounted) return null;
  final defaults = (options['defaults'] as Json?) ?? const {};
  final models = [
    for (final m in (options['models'] as List?) ?? const []) m as Json,
  ];
  final model = signal(defaults['model'] as String? ?? '');
  final quantization = signal(defaults['quantization'] as String? ?? 'hybrid');
  final language = signal(defaults['language'] as String? ?? 'auto');
  final captions = signal(true);
  bool autoLanguage() =>
      models.any((m) => m['value'] == model.value && m['autoLanguage'] == true);

  Widget fields(BuildContext context) => SignalBuilder(
    builder: (context) {
      final c = context.ec.colors;
      Widget field(String label, Widget control, {String? hint}) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 6,
        children: [
          EcLabel(label),
          control,
          if (hint != null)
            Text(hint, style: EcType.xs.copyWith(color: c.mutedForeground)),
        ],
      );
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        spacing: 12,
        children: [
          field(
            context.t('media.transcribe.model'),
            EcSelect<String>(
              value: model.value,
              label: context.t('media.transcribe.model'),
              options: [
                for (final m in models)
                  EcSelectOption(m['value'] as String, m['label'] as String),
              ],
              onChanged: (value) {
                model.value = value;
                if (autoLanguage()) language.value = 'auto';
              },
            ),
          ),
          field(
            context.t('media.transcribe.quantization'),
            EcSelect<String>(
              value: quantization.value,
              label: context.t('media.transcribe.quantization'),
              options: [
                for (final q in (options['quantizations'] as List?) ?? const [])
                  EcSelectOption(
                    (q as Json)['value'] as String,
                    q['label'] as String,
                  ),
              ],
              onChanged: (value) => quantization.value = value,
            ),
          ),
          field(
            context.t('media.transcribe.language'),
            EcSelect<String>(
              value: language.value,
              label: context.t('media.transcribe.language'),
              options: [
                for (final l in (options['languages'] as List?) ?? const [])
                  EcSelectOption(
                    (l as Json)['value'] as String,
                    l['label'] as String,
                  ),
              ],
              onChanged: autoLanguage() ? null : (v) => language.value = v,
            ),
            hint: autoLanguage()
                ? context.t('media.transcribe.parakeetChooseWhisper')
                : context.t('media.transcribe.whisperLanguageHint'),
          ),
          if (offerCaptions)
            Row(
              spacing: 12,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 2,
                    children: [
                      EcLabel(context.t('media.transcribe.captions')),
                      Text(
                        context.t('media.transcribe.addCaptions'),
                        style: EcType.xs.copyWith(color: c.mutedForeground),
                      ),
                    ],
                  ),
                ),
                EcSwitch(
                  value: captions.value,
                  semanticLabel: context.t('media.transcribe.addCaptions'),
                  onChanged: (value) => captions.value = value,
                ),
              ],
            ),
        ],
      );
    },
  );

  TranscribeValues values() => {
    'model': model.value,
    'quantization': quantization.value,
    'language': language.value,
    if (offerCaptions) 'captions': captions.value,
  };
  final title = hasTranscript
      ? context.t('media.transcribe.refreshTitle')
      : context.t('media.transcribe.generateTitle');
  if (context.prefersSheets) {
    return showEcSheet<TranscribeValues>(
      context: context,
      title: title,
      builder: (_) => scoped(
        context,
        Builder(
          builder: (sheet) => SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 16,
              children: [
                Text(
                  fileName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: EcType.sm.copyWith(
                    color: sheet.ec.colors.mutedForeground,
                  ),
                ),
                fields(sheet),
                EcButton(
                  label: sheet.t('media.transcribe.start'),
                  expand: true,
                  size: EcButtonSize.lg,
                  onPressed: () => Navigator.of(sheet).pop(values()),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
  return showEcDialog<TranscribeValues>(
    context: context,
    maxWidth: 448,
    title: title,
    description: fileName,
    body: scoped(context, Builder(builder: fields)),
    actions: [
      Builder(
        builder: (dialog) => EcButton(
          label: context.t('common.cancel'),
          variant: EcButtonVariant.outline,
          onPressed: () => Navigator.of(dialog).pop(),
        ),
      ),
      Builder(
        builder: (dialog) => EcButton(
          label: context.t('media.transcribe.start'),
          onPressed: () => Navigator.of(dialog).pop(values()),
        ),
      ),
    ],
  );
}

/// A media item's details: what the web's info popover lists.
Future<void> showMediaInfo(BuildContext context, MediaAsset media) {
  final json = media.json;
  final kind = MediaKind.of(media.mimeType);
  String? text(Object? value) =>
      value == null || value == '' || value == 0 ? null : '$value';
  final rows = <(String, String?)>[
    (context.t('media.info.type'), media.mimeType),
    if (kind.timed)
      (context.t('media.info.duration'), formatDuration(media.duration)),
    if (media.width > 0)
      (context.t('media.info.dimensions'), '${media.width}×${media.height}'),
    if (media.fps case final fps? when fps > 0)
      (
        context.t('media.info.frameRate'),
        context.t(
          'media.info.fpsValue',
          params: {'value': fps.toStringAsFixed(fps % 1 == 0 ? 0 : 2)},
        ),
      ),
    (context.t('media.info.codec'), text(json['codec'])),
    (context.t('media.info.size'), formatBytes(media.fileSize)),
  ];
  final captions = [
    for (final caption in (json['aiCaptions'] as List?) ?? const [])
      if ((caption as Map?)?['text'] case final String line) line,
  ];
  Widget body(BuildContext context) {
    final c = context.ec.colors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      spacing: 6,
      children: [
        for (final (label, value) in rows)
          if (value != null)
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 12,
              children: [
                SizedBox(
                  width: 96,
                  child: Text(
                    label,
                    style: EcType.xs.copyWith(color: c.mutedForeground),
                  ),
                ),
                Expanded(
                  child: SelectableText(
                    value,
                    style: EcType.mono.copyWith(color: c.foreground),
                  ),
                ),
              ],
            ),
        if (captions.isNotEmpty) ...[
          const SizedBox(height: 6),
          for (final line in captions)
            Text(line, style: EcType.xs.copyWith(color: c.mutedForeground)),
        ],
      ],
    );
  }

  return showEcPopover<void>(
    anchor: context,
    width: 320,
    builder: (context) => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      spacing: 12,
      children: [
        Text(
          media.fileName,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: EcType.sm.copyWith(
            fontWeight: FontWeight.w500,
            fontVariations: const [FontVariation('wght', 500)],
          ),
        ),
        body(context),
      ],
    ),
  );
}

Future<void> _transcribe(BuildContext context, List<String> ids) async {
  final library = _library(context);
  final media = context.engine.media.value;
  final status = context.engine.transcriptStatus.value;
  final values = await showTranscribeDialog(
    context,
    fileName: ids.length == 1
        ? media[ids.first]?.fileName ?? ''
        : tx(
            context,
            'transcript.selectedClips',
            '{{count}} selected clips',
            count: ids.length,
          ),
    hasTranscript: ids.any((id) => status[id] == 'ready'),
  );
  if (values == null) return;
  await library.call('library.transcribe', {'mediaIds': ids, 'values': values});
}

Future<void> _run(BuildContext context, String method, Json params) async {
  final library = _library(context);
  try {
    await library.call(method, params);
  } on BridgeException catch (error) {
    library.toast(error.message, type: EcToastType.error);
  }
}

/// The menu a media card opens (`MediaCardActionMenuItems`), for [media]
/// and the rest of the selection when it's part of it.
List<EcMenuEntry> mediaMenu(
  BuildContext context,
  MediaAsset media, {
  required bool broken,
}) {
  final library = _library(context);
  final engine = context.engine;
  final editor = context.editor;
  final customization = context.services<EditorCustomization>();
  final features = customization.features.value;
  final flags = library.flags.value[media.id] ?? MediaFlags.none;
  final ids = library.targets(media.id);
  final proxyStatus = engine.proxyStatus.value[media.id];
  final transcript = engine.transcriptStatus.value[media.id] ?? 'idle';
  final kind = MediaKind.of(media.mimeType);
  final preparing = flags.preparing;
  final hasProxy = proxyStatus == 'ready';
  final canProxy = flags.canProxy && !broken && !preparing;
  final transcribing = transcript == 'transcribing' || transcript == 'queued';
  final transcribable =
      (kind == MediaKind.video || kind == MediaKind.audio) && !broken;
  String t(String key, {Map<String, Object?> params = const {}}) =>
      context.t(key, params: params);

  List<EcMenuEntry> group(String feature, List<EcMenuEntry> entries) {
    if (entries.isEmpty || !features.shows(feature)) return const [];
    if (features.enabled(feature)) return entries;
    return [
      for (final entry in entries)
        switch (entry) {
          EcMenuItem() => EcMenuItem(
            label: entry.label,
            icon: entry.icon,
            enabled: false,
          ),
          EcMenuSub() => EcMenuItem(
            label: entry.label,
            icon: entry.icon,
            enabled: false,
          ),
          _ => entry,
        },
    ];
  }

  final groups = <List<EcMenuEntry>>[
    [
      for (final entry in customization.contributions.value.menusFor(
        MediaTarget(media),
      ))
        EcMenuItem(
          label: entry.label,
          icon: entry.icon,
          onSelected: () => entry.onSelect(editor, MediaTarget(media)),
        ),
    ],
    [
      if (!broken && !preparing && kind != MediaKind.unknown)
        EcMenuItem(
          label: tx(context, 'media.card.addToTimeline', 'Add to timeline'),
          icon: LucideIcons.plus,
          onSelected: () => addToTimeline(context, ids),
        ),
      EcMenuItem(
        label: t('media.info.mediaInfo'),
        icon: LucideIcons.info,
        onSelected: () => showMediaInfo(context, media),
      ),
    ],
    if (broken)
      group('media.relink', [
        EcMenuLabel(t('media.card.menuFile')),
        EcMenuItem(
          label: t('media.card.relinkFile'),
          icon: LucideIcons.refreshCw,
          onSelected: () => relinkMedia(context, media),
        ),
      ]),
    if (!broken && (canProxy || hasProxy))
      group('media.proxy', [
        EcMenuLabel(t('media.card.menuProxy')),
        if (canProxy && !hasProxy && proxyStatus != 'generating')
          EcMenuItem(
            label: t('media.card.generateProxy'),
            icon: LucideIcons.zap,
            onSelected: () => _run(context, 'library.proxies', {
              'mediaIds': ids,
              'action': 'generate',
            }),
          ),
        if (hasProxy)
          EcMenuItem(
            label: t('media.card.deleteProxy'),
            icon: LucideIcons.trash2,
            onSelected: () => _run(context, 'library.proxies', {
              'mediaIds': ids,
              'action': 'delete',
            }),
          ),
      ]),
    if (flags.canInterpolate && !broken && !preparing)
      group('ai.media', [
        EcMenuLabel(t('media.card.menuInterpolation')),
        if (flags.interpolating)
          EcMenuItem(
            label: t('media.card.cancelInterpolation'),
            icon: LucideIcons.x,
            onSelected: () => _run(context, 'library.interpolate', {
              'mediaIds': ids,
              'factor': null,
            }),
          )
        else
          EcMenuSub(
            label: t('media.card.interpolateFrames'),
            icon: LucideIcons.wind,
            entries: [
              for (final factor in const [2, 4, 8])
                EcMenuItem(
                  label: t(
                    'media.card.interpolateFactor',
                    params: {'factor': factor},
                  ),
                  onSelected: () => _run(context, 'library.interpolate', {
                    'mediaIds': ids,
                    'factor': factor,
                  }),
                ),
            ],
          ),
      ]),
    if (flags.canUpscale && !broken && !preparing)
      group('ai.media', [
        EcMenuLabel(t('media.card.menuUpscale')),
        if (flags.upscaling)
          EcMenuItem(
            label: t('media.card.cancelUpscale'),
            icon: LucideIcons.x,
            onSelected: () => _run(context, 'library.upscale', {
              'mediaIds': ids,
              'variant': null,
            }),
          )
        else
          EcMenuSub(
            label: t('media.card.upscaleVideo'),
            icon: LucideIcons.maximize2,
            entries: [
              for (final variant in const ['liveAction', 'animation', 'threeD'])
                EcMenuItem(
                  label: t('media.card.upscaleVariant.$variant'),
                  onSelected: () => _run(context, 'library.upscale', {
                    'mediaIds': ids,
                    'variant': variant,
                  }),
                ),
            ],
          ),
      ]),
    if (transcribable && !transcribing)
      group('ai.transcript', [
        EcMenuLabel(t('media.card.menuTranscript')),
        EcMenuItem(
          label: transcript == 'ready'
              ? t('media.card.refreshTranscript')
              : t('media.card.generateTranscript'),
          icon: LucideIcons.fileText,
          onSelected: () => _transcribe(context, ids),
        ),
        if (transcript == 'ready')
          EcMenuItem(
            label: t('media.card.deleteTranscript'),
            icon: LucideIcons.trash2,
            onSelected: () =>
                _run(context, 'library.deleteTranscripts', {'mediaIds': ids}),
          ),
      ]),
    if (transcribable && transcribing)
      group('ai.transcript', [
        EcMenuLabel(t('media.card.menuTranscript')),
        EcMenuItem(
          label: t('common.cancel'),
          icon: LucideIcons.x,
          onSelected: () =>
              _run(context, 'library.cancelTranscription', {'mediaIds': ids}),
        ),
      ]),
    if ((kind == MediaKind.video || kind == MediaKind.image) &&
        !broken &&
        !flags.tagging)
      group('ai.media', [
        EcMenuLabel(t('media.card.menuAi')),
        EcMenuItem(
          label: t('media.card.analyzeWithAI'),
          icon: LucideIcons.sparkles,
          onSelected: () => _run(context, 'library.analyze', {'mediaIds': ids}),
        ),
      ]),
    group('media.delete', [
      EcMenuItem(
        label: t('common.delete'),
        icon: LucideIcons.trash2,
        onSelected: () => deleteMedia(context, ids),
      ),
    ]),
  ];
  final entries = <EcMenuEntry>[];
  for (final entries_ in groups.where((g) => g.isNotEmpty)) {
    if (entries.isNotEmpty) entries.add(const EcMenuSeparator());
    entries.addAll(entries_);
  }
  return entries;
}
