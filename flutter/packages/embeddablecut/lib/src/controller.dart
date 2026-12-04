// SPDX-License-Identifier: MIT

import 'dart:async';
import 'dart:io';

import 'package:get_it/get_it.dart';
import 'package:signals/signals.dart';

import 'engine/bridge_client.dart';
import 'engine/device_files.dart';
import 'engine/engine_host.dart';
import 'engine/engine_state.dart';
import 'host/customization.dart';
import 'i18n/strings.dart';
import 'models/project.dart';
import 'models/timeline.dart';

/// A project document (`schemas/project-document.v1.schema.json`), as JSON.
typedef ProjectDocument = Map<String, Object?>;

/// What [EditorController.loadDocument] read.
class LoadResult {
  const LoadResult(
    this.project, {
    required this.migrated,
    required this.warnings,
  });

  final ProjectInfo project;

  /// The document was from an older schema and was migrated on the way in.
  final bool migrated;
  final List<Object?> warnings;
}

/// One edit operation's result from [EditorController.apply].
class EditResult {
  const EditResult(this.op, {this.callerId, this.detail});

  final String op;
  final String? callerId;

  /// The op's own result, such as the `id` of what it created.
  final Object? detail;
}

/// One device file added as media.
class AddedMedia {
  const AddedMedia({required this.file, this.asset, this.error});

  final File file;
  final MediaAsset? asset;

  /// Why it couldn't be added, as the engine says it.
  final String? error;
}

/// A finished export: the file is the host's to keep or delete.
class ExportResult {
  const ExportResult({
    required this.file,
    required this.fileName,
    required this.mimeType,
    required this.durationSeconds,
    required this.settings,
    required this.warnings,
  });

  final File file;
  final String fileName;
  final String mimeType;
  final double durationSeconds;

  /// The settings actually used, after codec fallbacks for this device.
  final Map<String, Object?> settings;
  final List<Object?> warnings;
}

/// An export underway: [progress] runs from 0 to 1.
class ExportProgress {
  const ExportProgress(this.progress, {this.stage});

  final double progress;
  final String? stage;
}

/// The host's handle on one editor: its engine, its project and its state.
///
/// Create one, give it to [EmbeddableCutEditor], and [dispose] it when the
/// editor goes. Everything an editor's UI reads comes from [state], as
/// signals; every change goes through this controller or the UI.
///
/// [language] is the editor's, native words and the engine's alike: a BCP 47
/// tag among the web editor's languages, the device's when null.
class EditorController {
  EditorController({
    String? productName,
    ImportMode? importMode,
    String? language,
  }) : importMode =
           importMode ??
           (Platform.isAndroid || Platform.isIOS
               ? ImportMode.copy
               : ImportMode.link) {
    services
      ..registerSingleton(
        EngineHost(productName: productName, language: language),
      )
      ..registerSingleton(EditorCustomization())
      ..registerSingleton(EditorStrings(productName: productName));
    unawaited(services<EditorStrings>().load(language));
    _stops.add(_bridge.on('change', (_) => _snapshotSoon()));
    _stops.add(_bridge.on('project', (_) => _snapshotSoon()));
    unawaited(_host.start());
  }

  final _stops = <void Function()>[];

  /// The project as it was a moment ago, for [recover] to load into a new
  /// engine: a dead page can't be asked for it.
  ProjectDocument? _snapshot;
  Timer? _snapshotTimer;

  void _snapshotSoon() {
    _snapshotTimer?.cancel();
    _snapshotTimer = Timer(const Duration(seconds: 3), () async {
      if (status.value != EngineStatus.ready) return;
      try {
        _snapshot = await toDocument();
      } on Object {
        // No project, or the page went mid-call: keep the last one.
      }
    });
  }

  /// Starts the engine over after the system stopped it (`status` failed),
  /// with the project as it was moments before, still unsaved if it was.
  Future<void> recover() async {
    final document = _snapshot;
    final dirty = state.isDirty.value;
    await _host.restart();
    await ready;
    if (document == null) return;
    await loadDocument(document);
    if (dirty) await invoke('timelineSettings.markDirty');
  }

  /// This editor's own services. Never the host's `GetIt.instance`.
  final services = GetIt.asNewInstance();

  /// How [addFiles] brings in files by default: copied on phones and tablets,
  /// whose pickers hand out copies the system clears; linked on desktops.
  final ImportMode importMode;

  EngineHost get _host => services<EngineHost>();
  BridgeClient get _bridge => _host.bridge;

  /// The engine's state, mirrored as signals.
  EngineState get state => _host.state;

  ReadonlySignal<EngineStatus> get status => _host.status;

  /// Why the engine failed, when [status] says it did.
  ReadonlySignal<String?> get failure => _host.failure;

  /// Completes once the engine takes calls.
  Future<void> get ready => _host.ready;

  /// The latest export's progress, or null when none is running.
  final exportProgress = signal<ExportProgress?>(null);

  Future<Object?> _call(String method, [Object? params]) async {
    await ready;
    return _bridge.call(method, params);
  }

  // --- projects --------------------------------------------------------------

  Future<ProjectInfo> createProject({
    required String name,
    int? width,
    int? height,
    double? fps,
    String? backgroundColor,
  }) async {
    final result = await _call('project.create', {
      'name': name,
      'width': ?width,
      'height': ?height,
      'fps': ?fps,
      'backgroundColor': ?backgroundColor,
    });
    return ProjectInfo.fromJson(result! as Map<String, Object?>);
  }

  /// Opens a project document, replacing what was loaded. Older documents
  /// migrate; newer and invalid ones are refused with a [BridgeException]
  /// (`SCHEMA_TOO_NEW`, `SCHEMA_INVALID`).
  Future<LoadResult> loadDocument(ProjectDocument document) async {
    final result = await _call('project.load', {
      'document': document,
    }) as Map<String, Object?>;
    return LoadResult(
      ProjectInfo.fromJson(result['project']! as Map<String, Object?>),
      migrated: result['migrated'] == true,
      warnings: (result['warnings'] as List?) ?? const [],
    );
  }

  /// The project as a portable document, for the host to store.
  Future<ProjectDocument> toDocument() async =>
      (await _call('project.toDocument'))! as ProjectDocument;

  /// Changes the project's name, canvas, frame rate or background.
  /// [framing] is `fit`, `fill` or `keep`.
  Future<ProjectInfo> updateProject({
    String? name,
    int? width,
    int? height,
    double? fps,
    String? backgroundColor,
    String? framing,
  }) async {
    final result = await _call('project.update', {
      'name': ?name,
      'width': ?width,
      'height': ?height,
      'fps': ?fps,
      'backgroundColor': ?backgroundColor,
      'framing': ?framing,
    });
    return ProjectInfo.fromJson(result! as Map<String, Object?>);
  }

  /// Says the host has saved the project as it is now.
  Future<void> markSaved() => _call('project.markSaved');

  Future<void> closeProject() => _call('project.close');

  // --- editing ---------------------------------------------------------------

  /// Applies edit operations (`schemas/edit-operation.v1.schema.json`) as one
  /// undo step.
  Future<List<EditResult>> apply(List<Map<String, Object?>> operations) async {
    final results =
        await _call('timeline.apply', {'operations': operations}) as List;
    return [
      for (final result in results.cast<Map<String, Object?>>())
        EditResult(
          result['op']! as String,
          callerId: result['callerId'] as String?,
          detail: result['detail'],
        ),
    ];
  }

  Future<void> undo() => _call('timeline.undo');
  Future<void> redo() => _call('timeline.redo');

  /// Calls one of the engine's actions by name (`timeline.splitItem`,
  /// `selection.selectItems`, …), as the editor's own UI does. These follow
  /// the engine and aren't a stable contract; [apply] is.
  Future<Object?> invoke(String action, [List<Object?> args = const []]) =>
      _call('actions.invoke', {'name': action, 'args': args});

  // --- playback --------------------------------------------------------------

  Future<void> play() => _call('playback.play');
  Future<void> pause() => _call('playback.pause');
  Future<void> togglePlayback() => state.isPlaying.value ? pause() : play();

  /// Moves the playhead. Ignored frames past the end are clamped by the engine.
  Future<void> seek(int frame) => _call('playback.seek', {'frame': frame});

  /// Shows [frame] in the preview without moving the playhead, as a scrub
  /// does; null returns to the playhead.
  Future<void> scrub(int? frame) => invoke('playback.setPreviewFrame', [frame]);

  // --- media -----------------------------------------------------------------

  /// Adds device files as media, copied in or linked per [mode] (this
  /// controller's [importMode] by default).
  Future<List<AddedMedia>> addFiles(
    List<File> files, {
    ImportMode? mode,
  }) async {
    await ready;
    final registry = _host.server.files;
    final entries = [
      for (final file in files)
        await registry.add(file, mode: mode ?? importMode),
    ];
    final results = await _call('media.addDeviceFiles', {
      'files': [
        for (final entry in entries)
          {
            'id': entry.id,
            'fileName': entry.fileName,
            'mimeType': ?entry.mimeType,
          },
      ],
    }) as List;
    final added = <AddedMedia>[];
    for (var i = 0; i < results.length; i++) {
      final result = results[i] as Map<String, Object?>;
      final asset = result['asset'] as Map<String, Object?>?;
      final error = result['error'] as String?;
      if (asset == null) await registry.remove(entries[i].id);
      added.add(
        AddedMedia(
          file: files[i],
          asset: asset == null ? null : MediaAsset(asset),
          error: error,
        ),
      );
    }
    return added;
  }

  /// Adds remote media, streamed in place.
  Future<Map<String, Object?>> addUrl(
    String url, {
    String? fileName,
    String? mimeType,
    String? key,
  }) async =>
      (await _call('media.addUrl', {
            'url': url,
            'fileName': ?fileName,
            'mimeType': ?mimeType,
            'key': ?key,
          }))!
          as Map<String, Object?>;

  // --- rendering -------------------------------------------------------------

  /// Exports the project on this device with the engine's export pipeline.
  /// [settings] are the web's `ClientExportSettings`.
  Future<ExportResult> export({
    Map<String, Object?>? settings,
    int? inFrame,
    int? outFrame,
  }) async {
    exportProgress.value = const ExportProgress(0);
    final stop = _bridge.on('exportProgress', (payload) {
      final map = payload as Map<String, Object?>?;
      exportProgress.value = ExportProgress(
        ((map?['progress'] as num?) ?? 0).toDouble().clamp(0, 1),
        stage: map?['stage'] as String?,
      );
    });
    try {
      final result = await _call('render.exportWithProgress', {
        'settings': ?settings,
        'inFrame': ?inFrame,
        'outFrame': ?outFrame,
      }) as Map<String, Object?>;
      final fileName = result['fileName'] as String? ?? 'export.mp4';
      final file = await _host.server.take(
        result['ref']! as String,
        fileName: fileName,
      );
      return ExportResult(
        file: file,
        fileName: fileName,
        mimeType: result['mimeType'] as String? ?? 'video/mp4',
        durationSeconds: (result['durationSeconds'] as num?)?.toDouble() ?? 0,
        settings: (result['settings'] as Map<String, Object?>?) ?? const {},
        warnings: (result['warnings'] as List?) ?? const [],
      );
    } finally {
      stop();
      exportProgress.value = null;
    }
  }

  /// One frame as the export draws it, as an image file.
  Future<File> renderFrame({
    int? frame,
    int? width,
    int? height,
    String format = 'image/jpeg',
  }) async {
    final result = await _call('render.frame', {
      'frame': ?frame,
      'width': ?width,
      'height': ?height,
      'format': format,
    }) as Map<String, Object?>;
    return _host.server.take(result['ref']! as String);
  }

  /// The project and its local media in one file, which opens anywhere.
  Future<File> toBundle() async {
    final result = await _call('project.toBundle') as Map<String, Object?>;
    return _host.server.take(result['ref']! as String);
  }

  // --- look ------------------------------------------------------------------

  /// Themes the engine's own pixels around the footage (the letterbox), to
  /// match the native UI's [EcTheme]; the UI calls this itself.
  Future<void> setEngineTheme(String mode, Map<String, String> tokens) =>
      _call('ui.setTheme', {
        'theme': {'mode': mode, 'tokens': tokens},
      });

  /// The item under the playhead on [trackId], if any.
  TimelineItem? itemAt(String trackId, int frame) {
    for (final item in state.itemsByTrack.value[trackId] ?? const []) {
      if (item.covers(frame)) return item;
    }
    return null;
  }

  void dispose() {
    _snapshotTimer?.cancel();
    for (final stop in _stops) {
      stop();
    }
    _host.dispose();
    unawaited(services.reset());
  }
}
