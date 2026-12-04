// SPDX-License-Identifier: MIT

import 'package:embeddablecut/src/features/export/export_sheet.dart';
import 'package:embeddablecut/src/features/library/library_models.dart';
import 'package:embeddablecut/src/features/library/transcript_panel.dart';
import 'package:embeddablecut/src/models/project.dart';
import 'package:flutter_test/flutter_test.dart';

MediaAsset media(
  String id,
  String mime, {
  String? name,
  int created = 0,
  int size = 0,
  List<String> captions = const [],
}) => MediaAsset({
  'id': id,
  'fileName': name ?? '$id.bin',
  'mimeType': mime,
  'createdAt': created,
  'fileSize': size,
  if (captions.isNotEmpty)
    'aiCaptions': [
      for (final text in captions) {'text': text, 'timeSec': 0},
    ],
});

void main() {
  test('kinds follow the engine: codecs stripped, HLS by its playlist', () {
    expect(MediaKind.of('video/webm;codecs=vp9'), MediaKind.video);
    expect(MediaKind.of('audio/webm; codecs=opus'), MediaKind.audio);
    expect(MediaKind.of('application/vnd.apple.mpegurl'), MediaKind.video);
    expect(MediaKind.of('audio/x-mpegurl'), MediaKind.audio);
    expect(MediaKind.of('application/lottie+json'), MediaKind.lottie);
    expect(MediaKind.of('video/x-flv'), MediaKind.unknown);
  });

  test('the library searches names and AI captions, then filters and sorts '
      'as the web does', () {
    final items = [
      media('a', 'video/mp4', name: 'beach.mp4', created: 1, size: 30),
      media('b', 'image/png', name: 'sunset.png', created: 3, size: 10),
      media(
        'c',
        'video/mp4',
        name: 'Clip.mp4',
        created: 2,
        size: 20,
        captions: ['A dog runs on the beach'],
      ),
    ];
    List<String> ids(List<MediaAsset> list) => [for (final m in list) m.id];

    expect(ids(filterMedia(items)), ['b', 'c', 'a']);
    expect(ids(filterMedia(items, query: 'BEACH')), ['c', 'a']);
    expect(ids(filterMedia(items, kind: MediaKind.video)), ['c', 'a']);
    expect(ids(filterMedia(items, sort: MediaSort.size)), ['a', 'c', 'b']);
    expect(ids(filterMedia(items, sort: MediaSort.name)), ['a', 'c', 'b']);
  });

  test('GIFs get a section of their own, and empty sections none', () {
    final groups = groupMedia([
      media('g', 'image/gif'),
      media('i', 'image/png'),
      media('v', 'video/mp4'),
    ]);
    expect(
      [for (final (group, _) in groups) group],
      [MediaGroup.video, MediaGroup.image, MediaGroup.gif],
    );
  });

  test('durations and runtimes read as the web writes them', () {
    expect(formatDuration(59.9), '0:59');
    expect(formatDuration(3725), '1:02:05');
    expect(formatDuration(double.nan), '0:00');
    expect(formatRuntime(42.4), '42s');
    expect(formatRuntime(125), '2m 5s');
    expect(formatBytes(1536), '1.5 KB');
    expect(formatBytes(5 * 1024 * 1024), '5.00 MB');
  });

  test('the grid fits as many columns as auto-fill would', () {
    final layout = gridColumns(300, 80, 4);
    expect(layout.columns, 3);
    expect(layout.width * 3 + 8, closeTo(300, 1e-9));
    expect(gridColumns(50, 80, 4).columns, 1);
  });

  test('a shift-click selects the run between the anchor and the item', () {
    final ordered = ['a', 'b', 'c', 'd'];
    expect(rangeSelection(ordered, 'c', 'a'), ['a', 'b', 'c']);
    expect(rangeSelection(ordered, null, 'b'), ['b']);
    expect(rangeSelection(ordered, 'gone', 'd'), ['d']);
  });

  test('the playing word is the one whose frames hold the playhead', () {
    TranscriptWord word(String key, int start, int end) => TranscriptWord({
      'key': key,
      'text': key,
      'startFrame': start,
      'endFrame': end,
    });
    final words = [word('a', 0, 10), word('b', 10, 20), word('c', 30, 40)];
    expect(activeWord(words, 0), 0);
    expect(activeWord(words, 19), 1);
    expect(activeWord(words, 25), -1, reason: 'a gap between words');
    expect(activeWord(words, 40), -1);
    expect(transcriptTimecode(3725.5), '1:02:05');
  });
}
