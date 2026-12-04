// SPDX-License-Identifier: MIT
//
// The media library's rules, as the engine has them: what kind a file is
// (`getMediaType`), how the list filters and sorts (`useFilteredMediaItems`),
// how it groups (media-library.svelte), how durations read
// (`formatDuration`). Pure, so the panel and the tests share them.

import '../../models/project.dart';

/// `getMediaType`: by the MIME type, codec parameters stripped.
enum MediaKind {
  video,
  audio,
  image,
  lottie,
  unknown;

  static const _video = {
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'video/x-matroska',
    'video/matroska',
    'video/x-msvideo',
  };
  static const _audio = {
    'audio/mp3',
    'audio/mpeg',
    'audio/wav',
    'audio/aac',
    'audio/x-m4a',
    'audio/mp4',
    'audio/ogg',
    'audio/webm',
  };
  static const _image = {
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/svg+xml',
  };
  static const _hls = {
    'application/vnd.apple.mpegurl',
    'application/x-mpegurl',
    'audio/mpegurl',
    'audio/x-mpegurl',
  };

  static MediaKind of(String mimeType) {
    final base = mimeType.split(';').first.trim().toLowerCase();
    if (_hls.contains(base)) {
      return base.startsWith('audio/') ? audio : video;
    }
    if (_video.contains(base)) return video;
    if (_audio.contains(base)) return audio;
    if (_image.contains(base)) return image;
    if (base == 'application/lottie+json') return lottie;
    return unknown;
  }

  /// Whether the card shows a duration.
  bool get timed => this == video || this == audio;
}

enum MediaSort {
  date('media.library.sortDate'),
  name('media.library.sortName'),
  size('media.library.sortSize');

  const MediaSort(this.labelKey);
  final String labelKey;
}

/// The library's sections, in the web's order.
enum MediaGroup {
  video('media.library.groupVideos'),
  audio('media.library.groupAudio'),
  image('media.library.groupImages'),
  gif('media.library.groupGifs'),
  lottie('media.library.groupLottie');

  const MediaGroup(this.labelKey);
  final String labelKey;

  static MediaGroup of(MediaAsset media) {
    if (media.mimeType == 'image/gif') return gif;
    return switch (MediaKind.of(media.mimeType)) {
      MediaKind.video => video,
      MediaKind.audio => audio,
      MediaKind.lottie => lottie,
      _ => image,
    };
  }
}

/// The items after search, type filter and sort: newest first by date,
/// largest first by size.
List<MediaAsset> filterMedia(
  Iterable<MediaAsset> media, {
  String query = '',
  MediaKind? kind,
  MediaSort sort = MediaSort.date,
}) {
  final needle = query.toLowerCase();
  final filtered = [
    for (final item in media)
      if ((needle.isEmpty ||
              item.fileName.toLowerCase().contains(needle) ||
              _captions(item).any((c) => c.toLowerCase().contains(needle))) &&
          (kind == null || MediaKind.of(item.mimeType) == kind))
        item,
  ];
  num created(MediaAsset item) => (item.json['createdAt'] as num?) ?? 0;
  filtered.sort(
    (a, b) => switch (sort) {
      MediaSort.name => _byName(a.fileName, b.fileName),
      MediaSort.date => created(b).compareTo(created(a)),
      MediaSort.size => b.fileSize.compareTo(a.fileSize),
    },
  );
  return filtered;
}

/// `localeCompare`'s order for file names: letters before case, so `beach`
/// sorts before `Clip`.
int _byName(String a, String b) {
  final folded = a.toLowerCase().compareTo(b.toLowerCase());
  return folded != 0 ? folded : a.compareTo(b);
}

Iterable<String> _captions(MediaAsset item) sync* {
  for (final caption in (item.json['aiCaptions'] as List?) ?? const []) {
    final text = (caption as Map?)?['text'];
    if (text is String) yield text;
  }
}

/// [items] by section, empty sections left out.
List<(MediaGroup, List<MediaAsset>)> groupMedia(List<MediaAsset> items) {
  final groups = {for (final group in MediaGroup.values) group: <MediaAsset>[]};
  for (final item in items) {
    groups[MediaGroup.of(item)]!.add(item);
  }
  return [
    for (final MapEntry(:key, :value) in groups.entries)
      if (value.isNotEmpty) (key, value),
  ];
}

/// `m:ss`, or `h:mm:ss` from an hour.
String formatDuration(double seconds) {
  if (seconds.isNaN || seconds < 0) return '0:00';
  final whole = seconds.floor();
  final hours = whole ~/ 3600;
  final minutes = (whole % 3600) ~/ 60;
  final secs = (whole % 60).toString().padLeft(2, '0');
  return hours > 0
      ? '$hours:${minutes.toString().padLeft(2, '0')}:$secs'
      : '$minutes:$secs';
}

/// The export dialog's `formatFileSize`.
String formatBytes(num bytes) {
  if (bytes < 1024) return '${bytes.round()} B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
  if (bytes < 1024 * 1024 * 1024) {
    return '${(bytes / (1024 * 1024)).toStringAsFixed(2)} MB';
  }
  return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
}

/// The minimum card width for the grid's size step (1–5).
const gridMinSize = {1: 80.0, 2: 110.0, 3: 140.0, 4: 200.0, 5: 280.0};
const gridGap = {1: 4.0, 2: 6.0, 3: 8.0, 4: 12.0, 5: 12.0};

/// The extensions the library imports, as the empty state lists them.
const mediaExtensions = [
  'mp4', 'webm', 'mov', 'avi', 'mkv', //
  'mp3', 'wav', 'ogg', 'm4a', 'aac', //
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', //
  'json', 'lottie',
];

String formatLabel(String extension) => switch (extension) {
  'webm' => 'WebM',
  'webp' => 'WebP',
  _ => extension.toUpperCase(),
};

/// `repeat(auto-fill, minmax(min(size, 100%), 1fr))`: how many columns fit,
/// and how wide each is.
({int columns, double width}) gridColumns(
  double available,
  double minSize,
  double gap,
) {
  if (available <= 0) return (columns: 1, width: 0);
  final columns = ((available + gap) / (minSize + gap)).floor().clamp(1, 999);
  return (columns: columns, width: (available - gap * (columns - 1)) / columns);
}

/// A selection extended from [anchor] to [id] across [ordered], as a
/// shift-click does.
List<String> rangeSelection(List<String> ordered, String? anchor, String id) {
  final from = anchor == null ? -1 : ordered.indexOf(anchor);
  final to = ordered.indexOf(id);
  if (from < 0 || to < 0) return [id];
  final lo = from < to ? from : to;
  final hi = from < to ? to : from;
  return ordered.sublist(lo, hi + 1);
}
