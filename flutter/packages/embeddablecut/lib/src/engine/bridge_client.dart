// SPDX-License-Identifier: MIT
//
// The host's end of the bridge (docs/BRIDGE.md): requests matched to their
// responses by id, and the page's events handed to whoever registered for
// them. JSON only; bytes travel through the loopback server.

import 'dart:async';
import 'dart:convert';

const bridgeProtocol = 'embeddablecut.bridge';
const bridgeVersion = 1;

/// A call the engine refused. [code] is the engine's (`EditorError`,
/// `SchemaError`); `BRIDGE_CLOSED` when the page went away first.
class BridgeException implements Exception {
  const BridgeException(this.code, this.message, [this.details]);

  final String code;
  final String message;
  final Object? details;

  @override
  String toString() => 'BridgeException($code): $message';
}

typedef EventHandler = void Function(Object? payload);

class BridgeClient {
  BridgeClient(this._post);

  /// Delivers a JSON string to the page.
  final Future<void> Function(String json) _post;

  final _pending = <int, Completer<Object?>>{};
  final _handlers = <String, Set<EventHandler>>{};
  var _nextId = 1;
  var _closed = false;

  /// Calls [method] and completes with its result, or a [BridgeException].
  Future<Object?> call(String method, [Object? params]) {
    if (_closed) {
      return Future.error(
        const BridgeException('BRIDGE_CLOSED', 'The editor page is gone'),
      );
    }
    final id = _nextId++;
    final completer = Completer<Object?>();
    _pending[id] = completer;
    _post(
      jsonEncode({
        'protocol': bridgeProtocol,
        'version': bridgeVersion,
        'id': id,
        'method': method,
        'params': ?params,
      }),
    ).catchError((Object error) {
      _pending
          .remove(id)
          ?.completeError(
            BridgeException(
              'BRIDGE_CLOSED',
              'The message could not be sent: $error',
            ),
          );
    });
    return completer.future;
  }

  /// Registers for [event]; returns what unregisters.
  void Function() on(String event, EventHandler handler) {
    (_handlers[event] ??= {}).add(handler);
    return () => _handlers[event]?.remove(handler);
  }

  /// A message from the page, as its channel delivered it.
  void receive(String json) {
    final Object? decoded;
    try {
      decoded = jsonDecode(json);
    } on FormatException {
      return;
    }
    if (decoded is! Map<String, Object?> ||
        decoded['protocol'] != bridgeProtocol) {
      return;
    }
    final id = decoded['id'];
    if (id is int && decoded.containsKey('ok')) {
      final completer = _pending.remove(id);
      if (completer == null) return;
      if (decoded['ok'] == true) {
        completer.complete(decoded['result']);
      } else {
        final error = decoded['error'] as Map<String, Object?>? ?? const {};
        completer.completeError(
          BridgeException(
            error['code'] as String? ?? 'ERROR',
            error['message'] as String? ?? 'The editor refused the call',
            error['details'],
          ),
        );
      }
      return;
    }
    final event = decoded['event'];
    if (event is String) {
      for (final handler in [...?_handlers[event]]) {
        handler(decoded['payload']);
      }
    }
  }

  /// Fails every call still waiting, keeping the handlers for a new page.
  void failPending() {
    for (final completer in _pending.values) {
      completer.completeError(
        const BridgeException('BRIDGE_CLOSED', 'The editor page restarted'),
      );
    }
    _pending.clear();
  }

  /// Fails every call still waiting, and any made later.
  void close() {
    _closed = true;
    for (final completer in _pending.values) {
      completer.completeError(
        const BridgeException('BRIDGE_CLOSED', 'The editor page is gone'),
      );
    }
    _pending.clear();
    _handlers.clear();
  }
}
