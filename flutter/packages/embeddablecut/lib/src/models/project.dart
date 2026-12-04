// SPDX-License-Identifier: MIT

import 'package:flutter/foundation.dart';

import 'timeline.dart';

num? _num(Object? value) => value is num ? value : null;

/// The loaded project's identity and canvas (`ProjectInfo` in the SDK).
@immutable
class ProjectInfo {
  const ProjectInfo({
    required this.id,
    required this.name,
    required this.width,
    required this.height,
    required this.fps,
    required this.backgroundColor,
  });

  /// From the engine's `Project` (the mirror) or the bridge's project summary.
  factory ProjectInfo.fromJson(Json json) {
    final metadata = json['metadata'] as Json? ?? json;
    return ProjectInfo(
      id: json['id'] as String,
      name: json['name'] as String? ?? '',
      width: _num(metadata['width'])?.round() ?? 1920,
      height: _num(metadata['height'])?.round() ?? 1080,
      fps: _num(metadata['fps'])?.toDouble() ?? 30,
      backgroundColor: metadata['backgroundColor'] as String? ?? '#000000',
    );
  }

  final String id;
  final String name;
  final int width;
  final int height;
  final double fps;

  /// A CSS color.
  final String backgroundColor;

  double get aspectRatio => width / height;

  @override
  bool operator ==(Object other) =>
      other is ProjectInfo &&
      other.id == id &&
      other.name == name &&
      other.width == width &&
      other.height == height &&
      other.fps == fps &&
      other.backgroundColor == backgroundColor;

  @override
  int get hashCode =>
      Object.hash(id, name, width, height, fps, backgroundColor);
}

/// One file in the project's media library (`MediaMetadata`).
@immutable
class MediaAsset {
  MediaAsset(this.json)
    : id = json['id'] as String,
      fileName = json['fileName'] as String? ?? '';

  final Json json;
  final String id;
  final String fileName;

  String get mimeType => json['mimeType'] as String? ?? '';

  /// Seconds; zero for stills.
  double get duration => _num(json['duration'])?.toDouble() ?? 0;
  int get width => _num(json['width'])?.round() ?? 0;
  int get height => _num(json['height'])?.round() ?? 0;
  double? get fps => _num(json['fps'])?.toDouble();
  int get fileSize => _num(json['fileSize'])?.round() ?? 0;
  String? get thumbnailId => json['thumbnailId'] as String?;

  bool get isVideo => mimeType.startsWith('video/');
  bool get isAudio => mimeType.startsWith('audio/');
  bool get isImage => mimeType.startsWith('image/');
}
