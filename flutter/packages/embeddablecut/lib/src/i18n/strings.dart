// SPDX-License-Identifier: MIT
//
// The web editor's translations, by its keys (`editor.mediaSidebar.media`),
// so the native UI reads the same words in the same languages. The files
// are the web's own, merged per language by tool/make_strings.mjs.

import 'dart:convert';

import 'package:flutter/services.dart';

import 'dart:ui' show PlatformDispatcher;

import 'package:flutter/widgets.dart';
import 'package:signals/signals.dart';

import '../editor_scope.dart';

const _root = 'packages/embeddablecut/assets/i18n';
const _fallback = 'en';

class EditorStrings {
  EditorStrings({this.productName});

  /// What `{{productName}}` reads, as on the web.
  final String? productName;

  /// The language in use: one the web editor has, nearest the one asked for.
  final language = signal(_fallback);
  final _strings = signal<Map<String, Object?>>(const {});
  Map<String, Object?> _english = const {};
  List<String> _supported = const [_fallback];

  /// Loads [requested] (a BCP 47 tag; the device's when null), falling back
  /// as the web does: the exact code, then its base language, then English.
  Future<void> load(String? requested, {AssetBundle? bundle}) async {
    final assets = bundle ?? rootBundle;
    if (_english.isEmpty) {
      _supported = (jsonDecode(
        await assets.loadString('$_root/languages.json'),
      ) as List).cast<String>();
      _english = _decode(await assets.loadString('$_root/$_fallback.json'));
    }
    final code = resolve(
      requested ?? PlatformDispatcher.instance.locale.toLanguageTag(),
      _supported,
    );
    final strings = code == _fallback
        ? _english
        : _decode(await assets.loadString('$_root/$code.json'));
    batch(() {
      language.value = code;
      _strings.value = strings;
    });
  }

  /// The web's `resolveSupportedLanguage`.
  static String resolve(String requested, List<String> supported) {
    final lower = requested.toLowerCase();
    for (final code in supported) {
      if (code.toLowerCase() == lower) return code;
    }
    final base = lower.split(RegExp('[-_]')).first;
    for (final code in supported) {
      if (code.toLowerCase().split('-').first == base) return code;
    }
    return _fallback;
  }

  static Map<String, Object?> _decode(String json) =>
      (jsonDecode(json) as Map).cast<String, Object?>();

  /// The string for [key], with i18next's `{{name}}` interpolation and
  /// `_one`/`_other` plurals by [count]. English stands in for anything
  /// untranslated, and the key itself for anything missing.
  String t(String key, {Map<String, Object?> params = const {}, int? count}) {
    final strings = _strings.value;
    String? lookup(Map<String, Object?> tree, String path) {
      Object? node = tree;
      for (final part in path.split('.')) {
        if (node is! Map) return null;
        node = node[part];
      }
      return node is String ? node : null;
    }

    String? find(String path) =>
        lookup(strings, path) ?? lookup(_english, path);
    String? text;
    if (count != null) {
      text =
          find('${key}_${_plural(language.value, count)}') ??
          find('${key}_other');
    }
    text ??= find(key);
    if (text == null) return key;
    final values = {'productName': ?productName, 'count': ?count, ...params};
    return text.replaceAllMapped(
      RegExp(r'\{\{\s*([\w.]+)\s*\}\}'),
      (match) => '${values[match.group(1)] ?? match.group(0)}',
    );
  }

  /// The CLDR plural categories the web's languages use for whole numbers.
  static String _plural(String language, int count) => switch (language) {
    'ja' || 'ko' || 'zh' => 'other',
    'fr' || 'pt-BR' => count <= 1 ? 'one' : 'other',
    _ => count == 1 ? 'one' : 'other',
  };
}

extension StringsContext on BuildContext {
  /// The editor's string for [key]; see [EditorStrings.t]. Read inside a
  /// SignalBuilder to follow a language change.
  String t(String key, {Map<String, Object?> params = const {}, int? count}) =>
      services<EditorStrings>().t(key, params: params, count: count);
}
