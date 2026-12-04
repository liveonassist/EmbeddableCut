// SPDX-License-Identifier: MIT
//
// Filmstrips and waveforms for the clips on screen, from the engine's own
// caches (ui/src/native/media-reads.ts): a filmstrip is followed while a clip
// of its media is in view and its JPEG frames arrive as uploads; a waveform's
// peaks arrive once per media and resolution. Frames decode off the UI
// thread, within a memory budget; painters take the nearest one they have.

import 'dart:async';
import 'dart:collection';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:signals/signals.dart';

import '../../engine/bridge_client.dart';
import '../../engine/engine_host.dart';
import '../../models/timeline.dart';
import 'timeline_viewport.dart';

/// Peaks per second the engine keeps (`WAVEFORM_LEVELS`), finest first.
const waveformLevels = [500, 100, 25, 10];

/// `chooseDisplayLevelForZoom`: full resolution from 16 px/s, else the
/// coarsest level with 1.5 peaks a pixel.
int waveformLevelFor(double pixelsPerSecond) {
  if (pixelsPerSecond >= 16) return waveformLevels.first;
  final needed = math.max(1.0, pixelsPerSecond * 1.5);
  for (final level in waveformLevels.reversed) {
    if (level >= needed) return level;
  }
  return waveformLevels.first;
}

class Waveform {
  const Waveform({
    required this.peaks,
    required this.channels,
    required this.sampleRate,
    required this.maxPeak,
    required this.duration,
  });

  /// Interleaved when [channels] is 2.
  final Float32List peaks;
  final int channels;
  final double sampleRate;
  final double maxPeak;
  final double duration;

  bool get stereo => channels >= 2;
  int get sampleCount => stereo ? peaks.length ~/ 2 : peaks.length;
}

class _Frame {
  _Frame(this.index, this.bytes);

  /// The source second (`FRAME_RATE` is 1).
  final int index;
  final Uint8List bytes;
}

class _Filmstrip {
  final frames = SplayTreeMap<int, _Frame>();
  int? followId;
  Timer? linger;

  /// One frame every clip of this media falls back to (`coverFrame`).
  int? cover;
}

/// The fetching side is behind this seam so tests can feed it.
abstract interface class MediaReads {
  Future<int> followFilmstrip(String mediaId);
  Future<void> unfollowFilmstrip(int id);
  void Function() onFilmstrip(void Function(Map<String, Object?> event) on);
  Future<Waveform?> waveform(String mediaId, int level);
  Future<Uint8List> take(String ref);
}

class EngineMediaReads implements MediaReads {
  EngineMediaReads(this.host);

  final EngineHost host;
  BridgeClient get _bridge => host.bridge;

  @override
  Future<int> followFilmstrip(String mediaId) async {
    await host.ready;
    final id = await _bridge.call('media.followFilmstrip', {
      'mediaId': mediaId,
    });
    return (id as num).toInt();
  }

  @override
  Future<void> unfollowFilmstrip(int id) =>
      _bridge.call('media.unfollowFilmstrip', {'id': id});

  @override
  void Function() onFilmstrip(void Function(Map<String, Object?> event) on) =>
      _bridge.on('filmstrip', (payload) {
        if (payload is Map) on(payload.cast());
      });

  @override
  Future<Waveform?> waveform(String mediaId, int level) async {
    await host.ready;
    final result = await _bridge.call('media.waveform', {
      'mediaId': mediaId,
      // `chooseLevelForZoom` takes this zoom to exactly [level].
      'pixelsPerSecond': level * 1.5,
    }) as Map<String, Object?>;
    final ref = result['ref'] as String?;
    if (ref == null) return null;
    final bytes = await take(ref);
    return Waveform(
      peaks: bytes.buffer.asFloat32List(
        bytes.offsetInBytes,
        bytes.lengthInBytes ~/ 4,
      ),
      channels: (result['channels'] as num?)?.toInt() ?? 1,
      sampleRate: (result['sampleRate'] as num?)?.toDouble() ?? 0,
      maxPeak: (result['maxPeak'] as num?)?.toDouble() ?? 1,
      duration: (result['duration'] as num?)?.toDouble() ?? 0,
    );
  }

  @override
  Future<Uint8List> take(String ref) async {
    final file = await host.server.take(ref);
    try {
      // Float32 views need 4-byte alignment; a fresh buffer has it.
      return Uint8List.fromList(await file.readAsBytes());
    } finally {
      unawaited(file.delete().then<void>((_) {}, onError: (_) {}));
    }
  }
}

class TimelineMedia {
  TimelineMedia(this._reads, {this.imageBudgetBytes = 96 << 20});

  final MediaReads _reads;

  /// Decoded frames stay within this many bytes, least recently drawn
  /// going first; their JPEGs stay until their media leaves the screen.
  final int imageBudgetBytes;

  /// Bumps when a frame or waveform arrives; painters repaint on it.
  final revision = signal(0);

  final _filmstrips = <String, _Filmstrip>{};
  final _images = <(String, int), ui.Image>{};
  final _decoding = <(String, int)>{};
  final _decodeQueue = Queue<(String, int)>();
  var _imageBytes = 0;
  var _activeDecodes = 0;
  final _waveforms = <(String, int), Waveform>{};
  final _waveformRequests = <(String, int)>{};
  Timer? _bump;
  final _retries = <Timer>{};
  void Function()? _stopEvents;
  EffectCleanup? _stopFollowing;
  var _disposed = false;

  /// Follows what's on screen in [viewport] until [dispose].
  void attach(
    TimelineViewport viewport, {
    required bool Function() filmstrips,
    required bool Function() waveforms,
  }) {
    _stopEvents = _reads.onFilmstrip(_receive);
    final onScreen = computed(() {
      final media = <String>{};
      final audio = <String>{};
      final left = viewport.scrollX.value;
      final right = left + viewport.width.value;
      final pps = viewport.pixelsPerSecond.value;
      final fps = viewport.fps.value;
      for (final item in viewport.engine.items.value.values) {
        final id = item.mediaId;
        if (id == null) continue;
        final x = item.from / fps * pps;
        final w = item.durationInFrames / fps * pps;
        if (x + w < left - 200 || x > right + 200) continue;
        if (item.type == ItemType.video) media.add(id);
        if (item.type == ItemType.audio && item.compositionId == null) {
          audio.add(id);
        }
      }
      return (video: media, audio: audio, level: waveformLevelFor(pps));
    });
    _stopFollowing = effect(() {
      final now = onScreen.value;
      final wantFilmstrips = filmstrips();
      final wantWaveforms = waveforms();
      untracked(() {
        _followOnly(wantFilmstrips ? now.video : const {});
        if (wantWaveforms) {
          for (final id in now.audio) {
            _requestWaveform(id, now.level);
          }
        }
      });
    });
  }

  // --- filmstrips --------------------------------------------------------

  void _followOnly(Set<String> wanted) {
    for (final id in wanted) {
      final strip = _filmstrips.putIfAbsent(id, _Filmstrip.new);
      strip.linger?.cancel();
      strip.linger = null;
      if (strip.followId == null) {
        strip.followId = -1;
        _reads.followFilmstrip(id).then((followId) {
          if (_disposed) return;
          strip.followId = followId;
        }, onError: (_) => strip.followId = null);
      }
    }
    for (final MapEntry(key: id, value: strip) in _filmstrips.entries) {
      if (wanted.contains(id) || strip.linger != null) continue;
      // Scrolling past and back shouldn't start the extraction over.
      strip.linger = Timer(const Duration(seconds: 10), () => _drop(id));
    }
  }

  void _drop(String id) {
    final strip = _filmstrips.remove(id);
    if (strip == null) return;
    final followId = strip.followId;
    if (followId != null && followId >= 0) {
      unawaited(_reads.unfollowFilmstrip(followId).catchError((_) {}));
    }
    _images.removeWhere((key, image) {
      if (key.$1 != id) return false;
      _imageBytes -= _sizeOf(image);
      image.dispose();
      return true;
    });
  }

  Future<void> _receive(Map<String, Object?> event) async {
    final mediaId = event['mediaId'] as String?;
    final ref = event['ref'] as String?;
    final strip = mediaId == null ? null : _filmstrips[mediaId];
    if (strip == null || ref == null) return;
    final Uint8List bytes;
    try {
      bytes = await _reads.take(ref);
    } catch (_) {
      return;
    }
    if (_disposed) return;
    for (final frame in (event['frames'] as List?) ?? const []) {
      if (frame is! Map) continue;
      final index = (frame['index'] as num).toInt();
      final offset = (frame['offset'] as num).toInt();
      final length = (frame['length'] as num).toInt();
      if (offset + length > bytes.length) continue;
      strip.frames[index] = _Frame(
        index,
        Uint8List.sublistView(bytes, offset, offset + length),
      );
    }
    _scheduleBump();
  }

  /// Whether [mediaId] has any frames yet.
  bool hasFilmstrip(String mediaId) =>
      _filmstrips[mediaId]?.frames.isNotEmpty ?? false;

  /// The frame nearest [second] if decoded, else the nearest decoded one,
  /// else the media's cover; asks for the right one to decode either way.
  ui.Image? frameNear(String mediaId, double second) {
    final strip = _filmstrips[mediaId];
    if (strip == null || strip.frames.isEmpty) return null;
    final frames = strip.frames;
    final after = frames.firstKeyAfter(second.floor()) ?? frames.lastKey()!;
    final atOrBefore = frames.lastKeyBefore(second.floor() + 1) ?? after;
    final index = (atOrBefore - second).abs() <= (after - second).abs()
        ? atOrBefore
        : after;
    final key = (mediaId, index);
    final image = _images.remove(key);
    if (image != null) {
      _images[key] = image;
      return image;
    }
    _queueDecode(key);
    strip.cover ??= frames.keys.elementAt(frames.length ~/ 2);
    for (var step = 1; step < 4; step++) {
      for (final near in [index - step, index + step]) {
        final fallback = _images[(mediaId, near)];
        if (fallback != null) return fallback;
      }
    }
    final cover = _images[(mediaId, strip.cover!)];
    if (cover == null) _queueDecode((mediaId, strip.cover!));
    return cover;
  }

  void _queueDecode((String, int) key) {
    if (_decoding.contains(key) || _images.containsKey(key)) return;
    _decoding.add(key);
    _decodeQueue.add(key);
    _pumpDecodes();
  }

  void _pumpDecodes() {
    while (_activeDecodes < 4 && _decodeQueue.isNotEmpty) {
      final key = _decodeQueue.removeLast();
      final frame = _filmstrips[key.$1]?.frames[key.$2];
      if (frame == null) {
        _decoding.remove(key);
        continue;
      }
      _activeDecodes++;
      _decode(frame.bytes).then((image) {
        _activeDecodes--;
        _decoding.remove(key);
        if (_disposed || !_filmstrips.containsKey(key.$1)) {
          image?.dispose();
        } else if (image != null) {
          _images[key] = image;
          _imageBytes += _sizeOf(image);
          _evict();
          _scheduleBump();
        }
        _pumpDecodes();
      });
    }
  }

  static Future<ui.Image?> _decode(Uint8List bytes) async {
    try {
      final codec = await ui.instantiateImageCodec(bytes);
      final frame = await codec.getNextFrame();
      codec.dispose();
      return frame.image;
    } catch (_) {
      return null;
    }
  }

  static int _sizeOf(ui.Image image) => image.width * image.height * 4;

  void _evict() {
    while (_imageBytes > imageBudgetBytes && _images.isNotEmpty) {
      final key = _images.keys.first;
      final image = _images.remove(key)!;
      _imageBytes -= _sizeOf(image);
      image.dispose();
    }
  }

  // --- waveforms ---------------------------------------------------------

  void _requestWaveform(String mediaId, int level) {
    final key = (mediaId, level);
    if (_waveforms.containsKey(key) || !_waveformRequests.add(key)) return;
    _reads
        .waveform(mediaId, level)
        .then(
          (waveform) {
            if (_disposed || waveform == null) return;
            _waveforms[key] = waveform;
            _scheduleBump();
          },
          onError: (Object error) {
            // A media file without audio, or not ready yet: try again later.
            if (_disposed) return;
            late final Timer retry;
            retry = Timer(const Duration(seconds: 5), () {
              _retries.remove(retry);
              _waveformRequests.remove(key);
            });
            _retries.add(retry);
          },
        );
  }

  /// [mediaId]'s waveform at [level], or the nearest level it has.
  Waveform? waveform(String mediaId, int level) {
    final exact = _waveforms[(mediaId, level)];
    if (exact != null) return exact;
    for (final other in waveformLevels) {
      final found = _waveforms[(mediaId, other)];
      if (found != null) return found;
    }
    return null;
  }

  /// Whether [mediaId]'s waveform is still on its way (to draw the
  /// skeleton rather than a flat line).
  bool waveformPending(String mediaId) =>
      _waveformRequests.any((key) => key.$1 == mediaId) &&
      waveform(mediaId, waveformLevels.first) == null;

  void _scheduleBump() {
    _bump ??= Timer(const Duration(milliseconds: 16), () {
      _bump = null;
      if (!_disposed) revision.value++;
    });
  }

  void dispose() {
    _disposed = true;
    _stopFollowing?.call();
    _stopEvents?.call();
    _bump?.cancel();
    for (final retry in _retries) {
      retry.cancel();
    }
    for (final id in [..._filmstrips.keys]) {
      _filmstrips[id]?.linger?.cancel();
      _drop(id);
    }
    for (final image in _images.values) {
      image.dispose();
    }
    _images.clear();
  }
}
