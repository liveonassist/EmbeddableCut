// SPDX-License-Identifier: MIT
//
// The platform's web view, as the engine needs it: load the page, take the
// page's messages on `EmbeddableCutHost`, run a script, show it. Flutter's
// webview_flutter on Android, iOS and macOS; WebView2 on Windows, which
// webview_flutter doesn't cover.

import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';
import 'package:webview_windows/webview_windows.dart' as win;

abstract class EngineWebView {
  /// This platform's, or null where the engine has none yet.
  static EngineWebView? forPlatform() {
    if (kIsWeb) return null;
    if (Platform.isAndroid || Platform.isIOS || Platform.isMacOS) {
      return _FlutterWebView();
    }
    if (Platform.isWindows) return _WindowsWebView();
    return null;
  }

  /// Prepares the view and loads [page]. [onMessage] gets every string the
  /// page posts to `EmbeddableCutHost`; [onTerminated] the system stopping
  /// the page's process, where the platform says so.
  Future<void> start(
    Uri page, {
    required void Function(String message) onMessage,
    required void Function() onTerminated,
  });

  Future<void> runJavaScript(String source);

  Widget buildView();

  void dispose();
}

class _FlutterWebView implements EngineWebView {
  late final WebViewController _web;

  /// The preview's gizmos take every touch on it, before any scroll around it.
  static final _gestures = {
    Factory<OneSequenceGestureRecognizer>(EagerGestureRecognizer.new),
  };

  @override
  Future<void> start(
    Uri page, {
    required void Function(String message) onMessage,
    required void Function() onTerminated,
  }) async {
    _web = WebViewController.fromPlatformCreationParams(
      switch (WebViewPlatform.instance) {
        WebKitWebViewPlatform() => WebKitWebViewControllerCreationParams(
          allowsInlineMediaPlayback: true,
          mediaTypesRequiringUserAction: const {},
        ),
        _ => const PlatformWebViewControllerCreationParams(),
      },
    );
    await _web.setJavaScriptMode(JavaScriptMode.unrestricted);
    await _web.setBackgroundColor(const Color(0x00000000));
    await _web.addJavaScriptChannel(
      'EmbeddableCutHost',
      onMessageReceived: (message) => onMessage(message.message),
    );
    await _web.setNavigationDelegate(
      NavigationDelegate(
        // Nothing navigates away from the engine.
        onNavigationRequest: (request) =>
            Uri.tryParse(request.url)?.host == '127.0.0.1'
            ? NavigationDecision.navigate
            : NavigationDecision.prevent,
        onWebResourceError: (error) {
          if (error.errorType ==
              WebResourceErrorType.webContentProcessTerminated) {
            onTerminated();
          }
        },
      ),
    );
    switch (_web.platform) {
      case AndroidWebViewController android:
        await android.setMediaPlaybackRequiresUserGesture(false);
        await AndroidWebViewController.enableDebugging(kDebugMode);
        await _guardRenderer(android.webViewIdentifier, onTerminated);
      case WebKitWebViewController webkit:
        await webkit.setInspectable(kDebugMode);
    }
    await _web.loadRequest(page);
  }

  /// Android ends the app when a renderer dies unanswered; the package's
  /// plugin answers for webview_flutter's client and says so here.
  Future<void> _guardRenderer(int id, void Function() onTerminated) async {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'rendererGone' && call.arguments['webView'] == id) {
        _dead = true;
        onTerminated();
      }
    });
    await _channel.invokeMethod('guardRenderer', {'webView': id});
  }

  static const _channel = MethodChannel('embeddablecut/web_view');

  /// The renderer died and Android destroyed the view: nothing may touch it.
  var _dead = false;

  @override
  Future<void> runJavaScript(String source) => _dead
      ? Future.error(StateError('The web view is gone'))
      : _web.runJavaScript(source);

  @override
  Widget buildView() => WebViewWidget.fromPlatformCreationParams(
    params: switch (_web.platform) {
      // Composited in the platform's own view hierarchy: what keeps the
      // engine's video and canvases in step with the native UI.
      AndroidWebViewController platform => AndroidWebViewWidgetCreationParams(
        controller: platform,
        displayWithHybridComposition: true,
        gestureRecognizers: _gestures,
      ),
      final platform => PlatformWebViewWidgetCreationParams(
        controller: platform,
        gestureRecognizers: _gestures,
      ),
    },
  );

  @override
  void dispose() {
    if (_dead) return;
    // The page holds the engine's memory; an empty page lets it go now
    // rather than when the platform collects the view.
    unawaited(
      _web.loadRequest(Uri.parse('about:blank')).catchError((Object _) {}),
    );
  }
}

/// WebView2. Unverified on Windows hardware so far: compiled, not run.
class _WindowsWebView implements EngineWebView {
  final _web = win.WebviewController();
  StreamSubscription<dynamic>? _messages;

  @override
  Future<void> start(
    Uri page, {
    required void Function(String message) onMessage,
    required void Function() onTerminated,
  }) async {
    await _web.initialize();
    await _web.setBackgroundColor(const Color(0x00000000));
    await _web.setPopupWindowPolicy(win.WebviewPopupWindowPolicy.deny);
    // WebView2 posts through `chrome.webview`; the page posts through the
    // channel every other platform names.
    await _web.addScriptToExecuteOnDocumentCreated(
      'window.EmbeddableCutHost = { postMessage: (json) => window.chrome.webview.postMessage(json) };',
    );
    _messages = _web.webMessage.listen((message) {
      if (message is String) onMessage(message);
    });
    await _web.loadUrl(page.toString());
  }

  @override
  Future<void> runJavaScript(String source) async {
    await _web.executeScript(source);
  }

  @override
  Widget buildView() => win.Webview(_web);

  @override
  void dispose() {
    unawaited(_messages?.cancel());
    unawaited(_web.dispose());
  }
}
