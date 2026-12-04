// SPDX-License-Identifier: MIT
//
// Ports of `engine/src/shared/utils/time-utils.ts`, so every timecode reads
// as the web's does, fractional frame rates included.

String _pad(int value) => value.toString().padLeft(2, '0');

(int, int, int, int) _parts(int frame, double fps) {
  final total = (frame / fps).floor();
  return (total ~/ 3600, total ~/ 60 % 60, total % 60, (frame % fps).floor());
}

/// `HH:MM:SS:FF`.
String formatTimecode(int frame, double fps) {
  final (h, m, s, f) = _parts(frame, fps);
  return '${_pad(h)}:${_pad(m)}:${_pad(s)}:${_pad(f)}';
}

/// `MM:SS:FF`, with hours only once there are some: the preview's.
String formatTimecodeCompact(int frame, double fps) {
  final (h, m, s, f) = _parts(frame, fps);
  final base = '${_pad(m)}:${_pad(s)}:${_pad(f)}';
  return h > 0 ? '${_pad(h)}:$base' : base;
}

/// `MM:SS.FF`: the inspector's, where the dot tells frames from seconds.
String formatTimecodeDotFrames(int frame, double fps) {
  final (h, m, s, f) = _parts(frame, fps);
  final base = '${_pad(m)}:${_pad(s)}.${_pad(f)}';
  return h > 0 ? '${_pad(h)}:$base' : base;
}
