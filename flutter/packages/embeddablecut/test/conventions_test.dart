// SPDX-License-Identifier: MIT
//
// Signals are the SDK's only reactivity, and Lucide its only icons. Nothing
// in the analyzer knows that, so it's checked here.

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

const forbidden = {
  'setState(': 'Write to a signal; read it in a SignalBuilder.',
  'ChangeNotifier': 'Use a signal.',
  'ValueNotifier': 'Use a signal.',
  'ValueListenableBuilder': 'Use SignalBuilder.',
  'ListenableBuilder': 'Use SignalBuilder.',
  'StreamBuilder': 'Mirror the stream into a signal at the seam.',
  'FutureBuilder': 'Hold the result in a signal.',
  'SignalsMixin': 'Deprecated in signals 7. Use SignalWidget or SignalBuilder.',
  'Watch(': 'Deprecated in signals 7. Use SignalBuilder.',
  '.watch(context)': 'Deprecated in signals 7. Use SignalBuilder.',
  'package:provider': 'Reach services through EditorScope.',
  'package:flutter_riverpod': 'Reach services through EditorScope.',
  'package:flutter_bloc': 'Reach services through EditorScope.',
  'Icons.': 'Icons are Lucide (LucideIcons).',
};

void main() {
  test('reactivity is signals and icons are Lucide, everywhere', () {
    final problems = <String>[];
    final sources = Directory('lib')
        .listSync(recursive: true)
        .whereType<File>()
        .where((file) => file.path.endsWith('.dart'));
    for (final file in sources) {
      final lines = file.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        final line = lines[i];
        if (line.trimLeft().startsWith('//')) continue;
        for (final entry in forbidden.entries) {
          final hit = entry.key == 'Icons.'
              ? RegExp(r'(^|[^A-Za-z])Icons\.').hasMatch(line)
              : line.contains(entry.key);
          if (hit) {
            problems.add(
              '${file.path}:${i + 1}: ${entry.key} — ${entry.value}',
            );
          }
        }
      }
    }
    expect(problems, isEmpty, reason: problems.join('\n'));
  });
}
