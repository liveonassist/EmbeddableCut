// SPDX-License-Identifier: MIT
//
// What the UI draws, read from the engine's JSON where it arrives. Each model
// keeps the JSON it came from: the engine's types grow with upstream, and an
// inspector shows fields no model names yet.

import 'package:flutter/foundation.dart';

/// JSON as the mirror delivers it.
typedef Json = Map<String, Object?>;

num? _num(Object? value) => value is num ? value : null;
double _double(Object? value, [double fallback = 0]) =>
    value is num ? value.toDouble() : fallback;
int _int(Object? value, [int fallback = 0]) =>
    value is num ? value.round() : fallback;
String? _string(Object? value) => value is String ? value : null;
bool _bool(Object? value, [bool fallback = false]) =>
    value is bool ? value : fallback;

/// The kinds of timeline item the engine has (`TimelineItem['type']`).
enum ItemType {
  video,
  audio,
  text,
  image,
  lottie,
  shape,
  adjustment,
  controller,
  composition,
  subtitle,
  unknown;

  static ItemType parse(Object? value) => ItemType.values.firstWhere(
    (type) => type.name == value,
    orElse: () => ItemType.unknown,
  );

  /// Has a picture, so it draws a filmstrip or a card on a video track.
  bool get visual => this != audio;
}

/// One clip, title, shape or other item on a track.
@immutable
class TimelineItem {
  TimelineItem(this.json)
    : id = json['id'] as String,
      trackId = json['trackId'] as String? ?? '',
      type = ItemType.parse(json['type']),
      from = _int(json['from']),
      durationInFrames = _int(json['durationInFrames']);

  final Json json;
  final String id;
  final String trackId;
  final ItemType type;

  /// First frame on the timeline.
  final int from;
  final int durationInFrames;

  /// One past the last frame.
  int get end => from + durationInFrames;
  String get label => _string(json['label']) ?? '';
  String? get mediaId => _string(json['mediaId']);
  String? get compositionId => _string(json['compositionId']);
  String? get linkedGroupId => _string(json['linkedGroupId']);
  int get trimStart => _int(json['trimStart']);
  int get trimEnd => _int(json['trimEnd']);
  int get sourceStart => _int(json['sourceStart']);
  int? get sourceEnd => _num(json['sourceEnd'])?.round();
  int? get sourceDuration => _num(json['sourceDuration'])?.round();
  double? get sourceFps => _num(json['sourceFps'])?.toDouble();
  double get speed => _double(json['speed'], 1);
  bool get isReversed => _bool(json['isReversed']);

  /// Clip gain in dB.
  double get volume => _double(json['volume']);
  double get audioFadeIn => _double(json['audioFadeIn']);
  double get audioFadeOut => _double(json['audioFadeOut']);
  String? get text => _string(json['text']);
  String? get color => _string(json['color']);
  List<Json> get effects =>
      (json['effects'] as List?)?.whereType<Json>().toList() ?? const [];

  /// Whether `frame` falls inside this item.
  bool covers(int frame) => frame >= from && frame < end;

  @override
  bool operator ==(Object other) =>
      other is TimelineItem && identical(other.json, json);

  @override
  int get hashCode => identityHashCode(json);
}

@immutable
class Track {
  Track(this.json)
    : id = json['id'] as String,
      name = _string(json['name']) ?? '',
      kind = _string(json['kind']),
      height = _double(json['height'], 60),
      order = _double(json['order']),
      locked = _bool(json['locked']),
      visible = _bool(json['visible'], true),
      muted = _bool(json['muted']),
      solo = _bool(json['solo']),
      syncLock = _bool(json['syncLock'], true),
      isGroup = _bool(json['isGroup']),
      isCollapsed = _bool(json['isCollapsed']),
      parentTrackId = _string(json['parentTrackId']);

  final Json json;
  final String id;
  final String name;

  /// `video`, `audio`, or null for a track that takes either.
  final String? kind;
  final double height;
  final double order;
  final bool locked;
  final bool visible;
  final bool muted;
  final bool solo;
  final bool syncLock;
  final bool isGroup;
  final bool isCollapsed;
  final String? parentTrackId;

  bool get isAudio => kind == 'audio';

  /// Track gain in dB.
  double get volume => _double(json['volume']);
}

@immutable
class Transition {
  Transition(this.json)
    : id = json['id'] as String,
      trackId = _string(json['trackId']) ?? '',
      leftClipId = _string(json['leftClipId']) ?? '',
      rightClipId = _string(json['rightClipId']) ?? '',
      durationInFrames = _int(json['durationInFrames']),
      alignment = _double(json['alignment'], 0.5),
      presentation = _string(json['presentation']) ?? '';

  final Json json;
  final String id;
  final String trackId;
  final String leftClipId;
  final String rightClipId;
  final int durationInFrames;

  /// 0 plays it all in the incoming clip, 1 all in the outgoing, 0.5 centered on the cut.
  final double alignment;
  final String presentation;
}

@immutable
class Marker {
  Marker(this.json)
    : id = json['id'] as String,
      frame = _int(json['frame']),
      label = _string(json['label']),
      color = _string(json['color']) ?? '';

  final Json json;
  final String id;
  final int frame;
  final String? label;

  /// A CSS color, as the engine stores it.
  final String color;
}

/// The keyframes animating one item: a lane per property.
@immutable
class ItemKeyframes {
  ItemKeyframes(this.json) : itemId = json['itemId'] as String? ?? '';

  final Json json;
  final String itemId;

  List<Json> get properties =>
      (json['properties'] as List?)?.whereType<Json>().toList() ?? const [];

  /// Every keyframed frame, relative to the item's start, for drawing ticks.
  List<int> get frames {
    final frames = <int>{};
    for (final property in properties) {
      for (final keyframe
          in (property['keyframes'] as List?)?.whereType<Json>() ??
              const <Json>[]) {
        frames.add(_int(keyframe['frame']));
      }
    }
    return frames.toList()..sort();
  }
}

/// A pre-comp, compound clip or sequence.
@immutable
class SubComposition {
  SubComposition(this.json)
    : id = json['id'] as String,
      name = _string(json['name']) ?? '';

  final Json json;
  final String id;
  final String name;
}
