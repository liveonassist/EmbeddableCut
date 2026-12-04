// SPDX-License-Identifier: MIT

import 'dart:convert';
import 'dart:io';

import 'package:embeddablecut/src/engine/device_files.dart';
import 'package:embeddablecut/src/engine/loopback_server.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

class _PageBundle extends CachingAssetBundle {
  @override
  Future<ByteData> load(String key) async {
    if (key == 'packages/embeddablecut/assets/editor/native.html') {
      return ByteData.sublistView(utf8.encode('<!doctype html>'));
    }
    throw FlutterError('no $key');
  }
}

void main() {
  late Directory temp;
  late LoopbackServer server;
  late DeviceFile clip;
  final client = HttpClient();

  setUp(() async {
    temp = await Directory.systemTemp.createTemp('loopback');
    final files = await DeviceFiles.open(Directory('${temp.path}/files'));
    final source = File('${temp.path}/clip.mp4')
      ..writeAsBytesSync(List.generate(1000, (i) => i % 256));
    clip = await files.add(source, mode: ImportMode.copy);
    server = await LoopbackServer.bind(
      files: files,
      sinkDir: Directory('${temp.path}/sink')..createSync(),
      token: 'secret',
      bundle: _PageBundle(),
    );
  });

  tearDown(() async {
    await server.close();
    await temp.delete(recursive: true);
  });

  Future<(int, List<int>, HttpHeaders)> get(
    String path, {
    Map<String, String> headers = const {},
  }) async {
    final request = await client.getUrl(Uri.parse('${server.origin}$path'));
    headers.forEach(request.headers.set);
    final response = await request.close();
    final bytes = await response.fold<List<int>>(
      [],
      (all, chunk) => all..addAll(chunk),
    );
    return (response.statusCode, bytes, response.headers);
  }

  test('serves a device file in the ranges the engine asks for', () async {
    final path = '/files/${clip.id}?token=secret';

    final (whole, all, _) = await get(path);
    final (partial, middle, headers) = await get(
      path,
      headers: {'range': 'bytes=10-19'},
    );
    final (_, tail, _) = await get(path, headers: {'range': 'bytes=-5'});
    final (beyond, _, _) = await get(path, headers: {'range': 'bytes=2000-'});

    expect((whole, all.length), (200, 1000));
    expect(partial, 206);
    expect(middle, List.generate(10, (i) => i + 10));
    expect(headers.value('content-range'), 'bytes 10-19/1000');
    expect(tail, List.generate(5, (i) => (995 + i) % 256));
    expect(beyond, 416);
  });

  test(
    'refuses files and uploads without the token, but not the page',
    () async {
      final (file, _, _) = await get('/files/${clip.id}?token=wrong');
      final (page, body, _) = await get('/native.html');

      expect(file, 403);
      expect((page, utf8.decode(body)), (200, '<!doctype html>'));
    },
  );

  test('refuses requests that name another host', () async {
    final (status, _, _) = await get(
      '/native.html',
      headers: {'host': 'attacker.example'},
    );

    expect(status, 403);
  });

  test('assembles an upload from its chunks, in order', () async {
    Future<int> post(String query, List<int> body) async {
      final request = await client.postUrl(
        Uri.parse('${server.origin}/sink/export-1?token=secret&$query'),
      );
      request.add(body);
      return (await request.close()).statusCode;
    }

    final taken = server.take('export-1', fileName: 'Cut.webm');
    expect(await post('offset=0', [1, 2, 3]), 204);
    expect(await post('offset=7', [9]), 409, reason: 'a chunk out of order');
    expect(await post('offset=3&final=1', [4, 5]), 204);

    final file = await taken;
    expect(await file.readAsBytes(), [1, 2, 3, 4, 5]);
    expect(file.path, endsWith('/Cut.webm'), reason: 'shared under its name');
  });
}
