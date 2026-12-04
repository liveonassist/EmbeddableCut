// SPDX-License-Identifier: MIT
//
// One HTTP server on 127.0.0.1 per process: the engine page and its assets,
// the device's media files (with Range, as the engine reads URL media in
// pieces), and a sink for the bytes the page sends back. One origin for all
// three, so the page is a secure context and reads its media same-origin.

import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:mime/mime.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'device_files.dart';

const _portKey = 'embeddablecut.loopbackPort';
const _assetRoot = 'packages/embeddablecut/assets/editor';

class LoopbackServer {
  LoopbackServer._(
    this._server,
    this.token,
    this.files,
    this._sinkDir,
    this._bundle,
  ) {
    _server.listen(_handle, onError: (_) {});
  }

  /// A server of its own, outside the process's: for tests.
  @visibleForTesting
  static Future<LoopbackServer> bind({
    required DeviceFiles files,
    required Directory sinkDir,
    required String token,
    AssetBundle? bundle,
  }) async => LoopbackServer._(
    await HttpServer.bind(InternetAddress.loopbackIPv4, 0),
    token,
    files,
    sinkDir,
    bundle ?? rootBundle,
  );

  /// Stops serving; only for servers from [bind].
  @visibleForTesting
  Future<void> close() => _server.close(force: true);

  static LoopbackServer? _shared;
  static Future<LoopbackServer>? _starting;
  static var _users = 0;

  /// The process's server, started on first use; [release] when done with it.
  static Future<LoopbackServer> acquire() async {
    _users++;
    if (_shared case final server?) return server;
    return _starting ??= _start().then((server) => _shared = server);
  }

  static Future<LoopbackServer> _start() async {
    final prefs = SharedPreferencesAsync();
    final remembered = await prefs.getInt(_portKey);
    HttpServer? server;
    if (remembered != null) {
      try {
        server = await HttpServer.bind(
          InternetAddress.loopbackIPv4,
          remembered,
        );
      } on SocketException {
        // Taken: the page's origin changes, and its caches start over.
      }
    }
    server ??= await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    if (server.port != remembered) await prefs.setInt(_portKey, server.port);
    final random = Random.secure();
    final token = List.generate(
      32,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    final support = await getApplicationSupportDirectory();
    final temp = await getTemporaryDirectory();
    final sinkDir = Directory(p.join(temp.path, 'embeddablecut', 'sink'));
    if (sinkDir.existsSync()) sinkDir.deleteSync(recursive: true);
    sinkDir.createSync(recursive: true);
    return LoopbackServer._(
      server,
      token,
      await DeviceFiles.open(Directory(p.join(support.path, 'embeddablecut'))),
      sinkDir,
      rootBundle,
    );
  }

  final HttpServer _server;
  final AssetBundle _bundle;

  /// Required on everything but the page's own files.
  final String token;
  final DeviceFiles files;
  final Directory _sinkDir;
  final _sinks = <String, _Sink>{};

  int get port => _server.port;
  String get origin => 'http://127.0.0.1:$port';

  /// The engine page, with this run's token.
  Uri pageUri({String? productName, String? language, String theme = 'dark'}) =>
      Uri.parse('$origin/native.html').replace(
        queryParameters: {
          'token': token,
          'theme': theme,
          'productName': ?productName,
          'lang': ?language,
        },
      );

  /// The bytes the page uploaded as [ref], once they've all arrived. The
  /// caller owns the file.
  ///
  /// With [fileName] it's named so, in a folder of its own: what the platform's
  /// share sheet and save dialog show is the file's own name.
  Future<File> take(String ref, {String? fileName}) async {
    final sink = _sinks[ref] ??= _Sink(File(p.join(_sinkDir.path, ref)));
    final file = await sink.done.future.whenComplete(() => _sinks.remove(ref));
    final name = fileName == null ? null : p.basename(fileName);
    if (name == null || name.isEmpty || name == '.' || name == '..') {
      return file;
    }
    final folder = await Directory(p.join(_sinkDir.path, '$ref.d')).create();
    return file.rename(p.join(folder.path, name));
  }

  void release() {
    if (--_users > 0) return;
    // Kept for the process: a server restarted on the same port would hand a
    // reloaded page a new token mid-session. The OS reclaims it on exit.
  }

  Future<void> _handle(HttpRequest request) async {
    final response = request.response;
    try {
      // DNS rebinding: a page elsewhere that resolves its own name to
      // 127.0.0.1 would arrive with its own Host.
      final host = request.headers.host;
      if (host != '127.0.0.1' && host != 'localhost') {
        return _fail(response, HttpStatus.forbidden);
      }
      final segments = request.uri.pathSegments;
      final head = segments.isEmpty ? '' : segments.first;
      if (head == 'files' || head == 'sink') {
        if (request.uri.queryParameters['token'] != token) {
          return _fail(response, HttpStatus.forbidden);
        }
        if (segments.length != 2) return _fail(response, HttpStatus.notFound);
        return head == 'files'
            ? await _serveFile(request, segments[1])
            : await _receive(request, segments[1]);
      }
      await _serveAsset(request, segments.join('/'));
    } catch (_) {
      _fail(response, HttpStatus.internalServerError);
    }
  }

  Future<void> _serveAsset(HttpRequest request, String path) async {
    final response = request.response;
    if (path.isEmpty) path = 'native.html';
    if (path.split('/').contains('..')) {
      return _fail(response, HttpStatus.notFound);
    }
    final ByteData data;
    try {
      data = await _bundle.load('$_assetRoot/$path');
    } catch (_) {
      // rootBundle throws a FlutterError for an asset that isn't there.
      return _fail(response, HttpStatus.notFound);
    }
    response.headers
      ..contentType = ContentType.parse(_mimeOf(path))
      // Vite hashes every asset's name; only the page itself changes in place.
      ..set(
        HttpHeaders.cacheControlHeader,
        path.endsWith('.html') ? 'no-cache' : 'max-age=31536000, immutable',
      );
    response.contentLength = data.lengthInBytes;
    response.add(
      data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
    );
    await response.close();
  }

  Future<void> _serveFile(HttpRequest request, String id) async {
    final response = request.response;
    final entry = files[id];
    if (entry == null) return _fail(response, HttpStatus.notFound);
    final file = files.fileOf(entry);
    if (!await file.exists()) return _fail(response, HttpStatus.notFound);
    final length = await file.length();
    response.headers
      ..contentType = ContentType.parse(
        entry.mimeType ?? _mimeOf(entry.fileName),
      )
      ..set(HttpHeaders.acceptRangesHeader, 'bytes')
      ..set(HttpHeaders.cacheControlHeader, 'no-store');
    var start = 0;
    var end = length - 1;
    final range = request.headers.value(HttpHeaders.rangeHeader);
    if (range != null) {
      final match = RegExp(r'^bytes=(\d*)-(\d*)$').firstMatch(range.trim());
      if (match == null) return _unsatisfiable(response, length);
      final first = match.group(1)!;
      final last = match.group(2)!;
      if (first.isEmpty) {
        // A suffix: the last N bytes.
        final suffix = int.tryParse(last) ?? 0;
        start = max(0, length - suffix);
      } else {
        start = int.parse(first);
        if (last.isNotEmpty) end = min(int.parse(last), length - 1);
      }
      if (start > end || start >= length) {
        return _unsatisfiable(response, length);
      }
      response.statusCode = HttpStatus.partialContent;
      response.headers.set(
        HttpHeaders.contentRangeHeader,
        'bytes $start-$end/$length',
      );
    }
    response.contentLength = length == 0 ? 0 : end - start + 1;
    if (request.method == 'HEAD' || length == 0) return response.close();
    await response.addStream(file.openRead(start, end + 1));
    await response.close();
  }

  Future<void> _receive(HttpRequest request, String ref) async {
    final response = request.response;
    if (request.method != 'POST' || !RegExp(r'^[\w-]+$').hasMatch(ref)) {
      return _fail(response, HttpStatus.badRequest);
    }
    final query = request.uri.queryParameters;
    final offset = int.tryParse(query['offset'] ?? '');
    final sink = _sinks[ref] ??= _Sink(File(p.join(_sinkDir.path, ref)));
    if (offset == null || offset != sink.written) {
      return _fail(response, HttpStatus.conflict);
    }
    await for (final chunk in request) {
      sink.out.add(chunk);
      sink.written += chunk.length;
    }
    await sink.out.flush();
    if (query['final'] == '1') {
      await sink.out.close();
      sink.done.complete(sink.file);
    }
    response.statusCode = HttpStatus.noContent;
    await response.close();
  }

  static String _mimeOf(String path) =>
      lookupMimeType(path) ??
      switch (p.extension(path)) {
        '.mjs' => 'text/javascript',
        '.wasm' => 'application/wasm',
        '.onnx' => 'application/octet-stream',
        _ => 'application/octet-stream',
      };

  static void _unsatisfiable(HttpResponse response, int length) {
    response.headers.set(HttpHeaders.contentRangeHeader, 'bytes */$length');
    _fail(response, HttpStatus.requestedRangeNotSatisfiable);
  }

  static void _fail(HttpResponse response, int status) {
    response.statusCode = status;
    unawaited(response.close());
  }
}

class _Sink {
  _Sink(this.file) : out = file.openWrite();

  final File file;
  final IOSink out;
  final done = Completer<File>();
  var written = 0;
}
