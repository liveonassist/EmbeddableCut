// SPDX-License-Identifier: MIT

import 'dart:convert';

import 'package:embeddablecut/src/i18n/strings.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

class _Strings extends CachingAssetBundle {
  static const files = {
    'languages.json': ['en', 'de', 'pt-BR'],
    'en.json': {
      'common': {'save': 'Save'},
      'media': {
        'count_one': '{{count}} file',
        'count_other': '{{count}} files',
      },
      'notice': '{{productName}} cannot access {{n}} media files',
      'onlyEnglish': 'English only',
    },
    'de.json': {
      'common': {'save': 'Speichern'},
      'media': {
        'count_one': '{{count}} Datei',
        'count_other': '{{count}} Dateien',
      },
    },
    'pt-BR.json': {
      'media': {
        'count_one': '{{count}} arquivo',
        'count_other': '{{count}} arquivos',
      },
    },
  };

  @override
  Future<ByteData> load(String key) async =>
      ByteData.sublistView(utf8.encode(await loadString(key)));

  @override
  Future<String> loadString(String key, {bool cache = true}) async =>
      jsonEncode(files[key.split('/').last]);
}

void main() {
  test(
    'reads the web’s strings by key, in the nearest language it has',
    () async {
      final strings = EditorStrings(productName: 'Acme Studio');

      await strings.load('de-AT', bundle: _Strings());

      expect(strings.language.value, 'de');
      expect(strings.t('common.save'), 'Speichern');
      expect(strings.t('media.count', count: 1), '1 Datei');
      expect(strings.t('media.count', count: 3), '3 Dateien');
      expect(strings.t('onlyEnglish'), 'English only');
      expect(strings.t('missing.key'), 'missing.key');
      expect(
        strings.t('notice', params: {'n': 2}),
        'Acme Studio cannot access 2 media files',
      );
    },
  );

  test('follows each language’s plural rules', () async {
    final strings = EditorStrings();

    await strings.load('pt-BR', bundle: _Strings());

    expect(strings.t('media.count', count: 0), '0 arquivo');
    expect(EditorStrings.resolve('zh-Hant', ['en', 'zh']), 'zh');
    expect(EditorStrings.resolve('xx', ['en', 'de']), 'en');
  });
}
