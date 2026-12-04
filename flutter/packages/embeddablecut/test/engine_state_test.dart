// SPDX-License-Identifier: MIT

import 'dart:convert';

import 'package:embeddablecut/src/engine/bridge_client.dart';
import 'package:embeddablecut/src/engine/engine_state.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, Object?> item(String id, int from) => {
  'id': id,
  'type': 'video',
  'trackId': 't1',
  'from': from,
  'durationInFrames': 30,
};

void main() {
  test(
    'applies the mirror’s patches, keeping unchanged items as they were',
    () {
      final state = EngineState();
      state.apply({
        'rev': 1,
        'slices': {
          'items': {
            'upsert': {'a': item('a', 0), 'b': item('b', 30)},
          },
          'playback': {
            'set': {'currentFrame': 4, 'isPlaying': false},
          },
        },
      });
      final a = state.items.value['a'];

      final consecutive = state.apply({
        'rev': 2,
        'slices': {
          'items': {
            'upsert': {'c': item('c', 60)},
            'remove': ['b'],
          },
          'selection': {
            'set': {
              'selectedItemIds': ['c'],
              'activeTool': 'razor',
            },
          },
        },
      });

      expect(consecutive, isTrue);
      expect(state.items.value.keys, unorderedEquals(['a', 'c']));
      expect(identical(state.items.value['a'], a), isTrue);
      expect(state.currentFrame.value, 4);
      expect(state.selectedItemIdSet.value, {'c'});
      expect(state.activeTool.value, EditTool.razor);
      expect(state.itemsByTrack.value['t1']!.map((item) => item.id), [
        'a',
        'c',
      ]);
    },
  );

  test('says when a patch was missed, so the mirror can start over', () {
    final state = EngineState()..apply({'rev': 1, 'slices': {}});

    expect(state.apply({'rev': 3, 'slices': {}}), isFalse);
  });

  test(
    'matches responses to calls and hands events to their handlers',
    () async {
      final sent = <Map<String, Object?>>[];
      final client = BridgeClient((json) async => sent.add(jsonDecode(json)));
      final events = <Object?>[];
      client.on('playback', events.add);

      final first = client.call('playback.state');
      final second = expectLater(
        client.call('timeline.apply', {'operations': []}),
        throwsA(
          isA<BridgeException>().having((e) => e.code, 'code', 'NO_PROJECT'),
        ),
      );
      await Future<void>.delayed(Duration.zero);
      String reply(Object id, Map<String, Object?> body) => jsonEncode({
        'protocol': bridgeProtocol,
        'version': bridgeVersion,
        'id': id,
        ...body,
      });
      client
        ..receive(
          reply(sent[1]['id']!, {
            'ok': false,
            'error': {'code': 'NO_PROJECT', 'message': 'No project is loaded'},
          }),
        )
        ..receive(
          reply(sent[0]['id']!, {
            'ok': true,
            'result': {'frame': 3},
          }),
        )
        ..receive(
          jsonEncode({
            'protocol': bridgeProtocol,
            'version': bridgeVersion,
            'event': 'playback',
            'payload': {'frame': 4},
          }),
        );

      expect(await first, {'frame': 3});
      await second;
      expect(events, [
        {'frame': 4},
      ]);
      expect(sent.first, containsPair('method', 'playback.state'));
    },
  );
}
