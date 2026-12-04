// SPDX-License-Identifier: MIT
//
// The library's seam to the page (`ui/src/native/library-methods.ts`): the
// state the mirror doesn't carry (task bars, card flags, stickers, the
// transcript document, the AI tab), as signals; catalogs and their preview
// sprites; thumbnails as files; and the view's own state (search, filter,
// sort, selection), which outlives a layout change.

import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:signals/signals.dart';

import '../../engine/bridge_client.dart';
import '../../engine/engine_host.dart';
import '../../models/project.dart';
import '../../models/timeline.dart';
import '../../widgets/ec_toast.dart';
import 'library_models.dart';

/// One background task bar under the media grid (`BackgroundTaskProgress`).
class TaskBar {
  TaskBar(Json json)
    : id = json['id'] as String? ?? '',
      color = json['color'] as String? ?? 'green',
      icon = json['icon'] as String?,
      spinner = json['spinner'] == true,
      label = json['label'] as String? ?? '',
      percent = ((json['percent'] as num?) ?? 0).toDouble(),
      indeterminate = json['indeterminate'] == true,
      meta = [
        for (final entry in (json['meta'] as List?) ?? const []) '$entry',
      ],
      cancel = json['cancel'] as String?,
      rows = [
        for (final row in (json['rows'] as List?) ?? const [])
          if (row is Json)
            (
              name: row['name'] as String? ?? '',
              detail: row['detail'] as String?,
              value: row['value'] as String? ?? '',
            ),
      ];

  final String id;
  final String color;
  final String? icon;
  final bool spinner;
  final String label;
  final double percent;
  final bool indeterminate;
  final List<String> meta;
  final String? cancel;
  final List<({String name, String? detail, String value})> rows;
}

/// What a card and its menu need beyond the mirrored metadata.
class MediaFlags {
  const MediaFlags(this.json);

  static const none = MediaFlags({});

  final Json json;

  bool get preparing => json['preparing'] == true;
  bool get canProxy => json['canProxy'] == true;
  bool get canInterpolate => json['canInterpolate'] == true;
  bool get canUpscale => json['canUpscale'] == true;
  bool get interpolating => json['interpolating'] == true;
  bool get upscaling => json['upscaling'] == true;
  bool get tagging => json['tagging'] == true;
  int? get transcriptPercent => (json['transcriptPercent'] as num?)?.round();
  int get captions => (json['captions'] as num?)?.round() ?? 0;
  String get storage => json['storage'] as String? ?? '';
}

/// A catalog's previews in one image, a tile per key.
class Sprite {
  Sprite(this.image, Json json)
    : columns = (json['columns'] as num).toInt(),
      tileWidth = (json['tileWidth'] as num).toDouble(),
      tileHeight = (json['tileHeight'] as num).toDouble(),
      drawn = [for (final d in (json['drawn'] as List?) ?? const []) d == true],
      index = {
        for (final (i, key) in ((json['keys'] as List?) ?? const []).indexed)
          '$key': i,
      };

  final ui.Image image;
  final int columns;
  final double tileWidth;
  final double tileHeight;
  final List<bool> drawn;
  final Map<String, int> index;

  int get length => drawn.length;

  /// Where tile [i] is in [image].
  ui.Rect tile(int i) => ui.Rect.fromLTWH(
    (i % columns) * tileWidth,
    (i ~/ columns) * tileHeight,
    tileWidth,
    tileHeight,
  );
}

enum MediaView { grid, list }

class LibraryService {
  LibraryService(this._host, this._toaster) {
    _stops.add(
      effect(() {
        if (_host.status.value == EngineStatus.ready) unawaited(_follow());
      }),
    );
    final bridge = _host.bridge;
    _stops
      ..add(bridge.on('library', (payload) => _apply(payload as Json?)))
      ..add(
        bridge.on('libraryTranscript', (p) => transcript.value = p as Json?),
      )
      ..add(bridge.on('libraryAi', (p) => ai.value = p as Json?))
      ..add(bridge.on('libraryNotice', (p) => notify(p as Json?)));
  }

  final EngineHost _host;
  final EcToaster _toaster;
  final _stops = <void Function()>[];
  final _temp = <File>[];
  var _disposed = false;

  // --- from the page ---------------------------------------------------------

  /// What media the host accepts (`MediaSourcePolicy`).
  final localSource = signal(true);
  final urlSource = signal(true);
  final isLoading = signal(false);
  final isScanning = signal(false);
  final errorLink = signal<String?>(null);
  final tasks = signal<List<TaskBar>>(const []);
  final flags = signal<Map<String, MediaFlags>>(const {});
  final stickers = signal<Json>(const {});
  final transcript = signal<Json?>(null);
  final ai = signal<Json?>(null);

  // --- the view's own --------------------------------------------------------

  final query = signal('');
  final kind = signal<MediaKind?>(null);
  final sort = signal(MediaSort.date);
  final view = signal(MediaView.grid);

  /// 1–5, the grid slider (`mediaItemSize`, the web's default 1).
  final itemSize = signal(1);
  final selection = signal<List<String>>(const []);
  final closedGroups = signal<Set<MediaGroup>>(const {});
  String? anchor;

  /// The last card clicked, and when: a second click on it soon after adds.
  (String, DateTime)? lastClick;

  Future<void> _follow() async {
    try {
      await call('library.watch');
    } on BridgeException {
      // The page went away; the next ready follows again.
    }
  }

  void _apply(Json? json) {
    if (json == null) return;
    batch(() {
      final sources = json['sources'] as Json?;
      localSource.value = sources?['local'] != false;
      urlSource.value = sources?['url'] != false;
      isLoading.value = json['isLoading'] == true;
      isScanning.value = json['isScanning'] == true;
      errorLink.value = json['errorLink'] as String?;
      tasks.value = [
        for (final bar in (json['tasks'] as List?) ?? const [])
          if (bar is Json) TaskBar(bar),
      ];
      flags.value = {
        for (final MapEntry(:key, :value)
            in ((json['flags'] as Json?) ?? const {}).entries)
          key: MediaFlags(value as Json),
      };
      stickers.value = (json['stickers'] as Json?) ?? const {};
    });
  }

  Future<Object?> call(String method, [Object? params]) async {
    await _host.ready;
    return _host.bridge.call(method, params);
  }

  /// A result the web would toast: `{type, message}`.
  void notify(Json? notice) {
    final message = notice?['message'];
    if (message is! String || message.isEmpty) return;
    switch (notice?['type']) {
      case 'success':
        _toaster.success(message);
      case 'warning':
        _toaster.warning(message);
      case 'error':
        _toaster.error(message);
      default:
        _toaster.info(message);
    }
  }

  void toast(String message, {EcToastType type = EcToastType.normal}) =>
      _toaster.show(message, type: type);

  // --- thumbnails ------------------------------------------------------------

  final _thumbnails = <String, Signal<File?>>{};

  /// [media]'s thumbnail as a file, null until it's fetched (or if it has
  /// none). Fetched once per thumbnail id.
  ReadonlySignal<File?> thumbnail(MediaAsset media) {
    final key = '${media.id}:${media.thumbnailId}';
    final existing = _thumbnails[key];
    if (existing != null) return existing;
    final result = _thumbnails[key] = signal<File?>(null);
    unawaited(() async {
      try {
        final upload = await call('library.thumbnail', {'mediaId': media.id});
        final ref = (upload as Json?)?['ref'] as String?;
        if (ref == null || _disposed) return;
        final file = await _host.server.take(ref);
        _temp.add(file);
        result.value = file;
      } catch (_) {
        // No thumbnail: the card draws its type icon.
      }
    }());
    return result;
  }

  // --- catalogs --------------------------------------------------------------

  final catalogs = signal<Json?>(null);
  final _posters = <String, Signal<Sprite?>>{};
  final _sweeps = <String, Future<Sprite?>>{};

  Future<void> loadCatalogs() async {
    if (catalogs.value != null) return;
    try {
      catalogs.value = await call('library.catalogs') as Json?;
    } on BridgeException {
      // Shown empty; the tab asks again when it's next opened.
    }
  }

  /// `effects` or `transitions` posters, rendered once by the page's GPU
  /// pipelines (or their Canvas 2D fallbacks) into one image.
  ReadonlySignal<Sprite?> posters(String kind) {
    final existing = _posters[kind];
    if (existing != null) return existing;
    final result = _posters[kind] = signal<Sprite?>(null);
    unawaited(
      _sprite('library.posters', {'kind': kind}).then((sprite) {
        if (!_disposed) result.value = sprite;
      }),
    );
    return result;
  }

  /// One entry's hover sweep, frame by frame.
  Future<Sprite?> sweep(String kind, String key) => _sweeps['$kind/$key'] ??=
      _sprite('library.sweep', {'kind': kind, 'key': key});

  Future<Sprite?> _sprite(String method, Json params) async {
    try {
      final json = await call(method, params) as Json?;
      final ref = json?['ref'] as String?;
      if (json == null || ref == null) return null;
      final file = await _host.server.take(ref);
      final bytes = await file.readAsBytes();
      unawaited(file.delete().catchError((_) => file));
      // Decoded by the engine's image decoder, off the UI thread.
      final codec = await ui.instantiateImageCodec(bytes);
      final frame = await codec.getNextFrame();
      return Sprite(frame.image, json);
    } catch (_) {
      return null;
    }
  }

  // --- selection -------------------------------------------------------------

  void select(String id, {bool toggle = false, List<String>? range}) {
    if (range != null) {
      selection.value = range;
      return;
    }
    final current = selection.value;
    if (toggle) {
      selection.value = current.contains(id)
          ? [
              for (final other in current)
                if (other != id) other,
            ]
          : [...current, id];
    } else {
      selection.value = [id];
    }
    anchor = id;
  }

  void clearSelection() {
    selection.value = const [];
    anchor = null;
  }

  /// The ids a card's menu acts on: the selection when it's part of it.
  List<String> targets(String id) {
    final selected = selection.value;
    return selected.length > 1 && selected.contains(id) ? selected : [id];
  }

  void dispose() {
    _disposed = true;
    for (final stop in _stops) {
      stop();
    }
    for (final file in _temp) {
      unawaited(file.delete().catchError((_) => file));
    }
  }
}
