// SPDX-License-Identifier: MIT
//
// The engine's web view and everything it needs: the loopback server, the
// bridge, and the mirror's signals. One per editor. The web view belongs to
// its controller here, not to a widget, so the preview can move between
// layouts (a phone unfolding) without the engine starting over.

import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:signals/signals.dart';

import 'bridge_client.dart';
import 'engine_state.dart';
import 'engine_web_view.dart';
import 'loopback_server.dart';

enum EngineStatus { starting, ready, failed }

class EngineHost {
  EngineHost({this.productName, this.language});

  /// The engine's language (`changeAppLanguage`); the device's when null.
  final String? language;

  /// What the engine's copy calls the editor (`setProductName`).
  final String? productName;

  final state = EngineState();
  final status = signal(EngineStatus.starting);

  /// Why the engine couldn't start or stopped, for the failed state's copy.
  final failure = signal<String?>(null);

  /// The web view exists, so the preview can be built.
  final serving = signal(false);

  late final BridgeClient bridge = BridgeClient(_post);
  LoopbackServer? _server;
  EngineWebView? _web;
  var _ready = Completer<void>();
  final _stops = <void Function()>[];
  var _disposed = false;

  /// Completes once the engine answers calls; fails if it can't start.
  Future<void> get ready => _ready.future;

  LoopbackServer get server {
    final server = _server;
    if (server == null) throw StateError('The engine has not started');
    return server;
  }

  Future<void> start() async {
    final web = _web = EngineWebView.forPlatform();
    if (web == null) {
      _fail(
        'This platform has no web view for the engine yet. '
        'Android, iOS, macOS and Windows are supported.',
      );
      return;
    }
    final LoopbackServer server;
    try {
      server = _server = await LoopbackServer.acquire();
    } catch (error) {
      _fail('The editor could not start its local server: $error');
      return;
    }
    if (_disposed) return;
    _stops
      ..add(bridge.on('ready', (_) => _onReady()))
      ..add(
        bridge.on('fatal', (payload) {
          final message = (payload as Map?)?['message'];
          _fail('The editor engine stopped: $message');
        }),
      )
      ..add(
        bridge.on('state', (payload) {
          if (payload is! Map) return;
          // A gap means a lost patch: start the mirror over with whole slices.
          if (!state.apply(payload.cast())) unawaited(_watch());
        }),
      );

    await _load(web, server);
  }

  Future<void> _load(EngineWebView web, LoopbackServer server) async {
    await web.start(
      server.pageUri(productName: productName, language: language),
      onMessage: bridge.receive,
      onTerminated: () => _fail('The editor engine was stopped by the system.'),
    );
    serving.value = true;
  }

  /// Starts the engine over in a new web view, after the system stopped the
  /// last one. The state and the bridge stay, so nothing above notices but
  /// the status; what was loaded is the caller's to load again.
  Future<void> restart() async {
    final server = _server;
    if (server == null || _disposed) return;
    _web?.dispose();
    bridge.failPending();
    batch(() {
      serving.value = false;
      failure.value = null;
      status.value = EngineStatus.starting;
    });
    _ready = Completer<void>();
    final web = _web = EngineWebView.forPlatform()!;
    await _load(web, server);
  }

  Future<void> _onReady() async {
    try {
      state.reset();
      await _watch();
      status.value = EngineStatus.ready;
      if (!_ready.isCompleted) _ready.complete();
    } on BridgeException catch (error) {
      _fail(error.message);
    }
  }

  Future<void> _watch() =>
      bridge.call('state.watch', {'slices': mirroredSlices});

  void _fail(String message) {
    batch(() {
      failure.value = message;
      status.value = EngineStatus.failed;
    });
    if (!_ready.isCompleted) _ready.completeError(StateError(message));
  }

  Future<void> _post(String json) async {
    final web = _web;
    if (web == null || _disposed) throw StateError('No web view');
    await web.runJavaScript(
      'window.embeddableCutBridge && window.embeddableCutBridge.receive(${jsonEncode(json)})',
    );
  }

  /// The web view, for the preview pane. Only one may be on screen at once.
  Widget buildView() => _web?.buildView() ?? const SizedBox.expand();

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    for (final stop in _stops) {
      stop();
    }
    bridge.close();
    _web?.dispose();
    _web = null;
    _server?.release();
  }
}
