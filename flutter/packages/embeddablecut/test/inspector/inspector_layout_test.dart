// SPDX-License-Identifier: MIT
//
// Every section lays out, at the sidebar's width and on a phone, from the
// models the page sends: no overflow, no throw, mixed values and all.

import 'package:embeddablecut/src/controller.dart';
import 'package:embeddablecut/src/editor_scope.dart';
import 'package:embeddablecut/src/features/inspector/inspector_panel.dart';
import 'package:embeddablecut/src/features/inspector/inspector_service.dart';
import 'package:embeddablecut/src/theme/ec_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

const _catalog = {
  'blendModes': [
    {
      'label': 'Normal',
      'modes': [
        {'value': 'normal', 'label': 'Normal'},
      ],
    },
  ],
  'fonts': [
    {
      'value': 'Inter',
      'label': 'Inter',
      'family': 'Inter',
      'weights': [400, 700],
    },
  ],
  'textStylePresets': [
    {'id': 'lower-third', 'label': 'Lower third'},
  ],
  'textEffectPresets': [
    {'id': 'none', 'label': 'None'},
    {'id': 'shadow', 'label': 'Shadow'},
    {'id': 'outline', 'label': 'Outline'},
  ],
  'effectCategories': [
    {
      'category': 'blur',
      'label': 'Blur',
      'effects': [
        {
          'id': 'gpu-blur',
          'name': 'Gaussian Blur',
          'params': [
            {
              'key': 'radius',
              'type': 'number',
              'label': 'Radius',
              'default': 4,
              'min': 0,
              'max': 50,
              'step': 1,
              'animatable': true,
              'options': [],
            },
            {
              'key': 'mode',
              'type': 'select',
              'label': 'Mode',
              'default': 'a',
              'min': 0,
              'max': 1,
              'step': 0.01,
              'animatable': false,
              'options': [
                {'value': 'a', 'label': 'A'},
              ],
            },
            {
              'key': 'tint',
              'type': 'color',
              'label': 'Tint',
              'default': '#ffffff',
              'min': 0,
              'max': 1,
              'step': 0.01,
              'animatable': true,
              'options': [],
            },
            {
              'key': 'on',
              'type': 'boolean',
              'label': 'Enabled',
              'default': true,
              'min': 0,
              'max': 1,
              'step': 0.01,
              'animatable': false,
              'options': [],
            },
            {
              'key': 'caption',
              'type': 'text',
              'label': 'Caption',
              'default': '',
              'min': 0,
              'max': 1,
              'step': 0.01,
              'animatable': false,
              'options': [],
            },
          ],
        },
      ],
    },
  ],
  'effectPresets': [
    {'id': 'p', 'name': 'Preset'},
  ],
  'eqPresets': [
    {'id': 'flat', 'label': 'Flat'},
  ],
};

Map<String, Object?> _band(String key, String label) => {
  'key': key,
  'label': label,
  'title': label,
  'type': 'peaking',
  'enabled': true,
  'frequencyHz': 1000,
  'gainDb': null,
  'q': 0.7,
  'minFrequencyHz': 20,
  'maxFrequencyHz': 20000,
  'showsGain': true,
  'showsQ': true,
  'hidden': false,
  'filterOptions': [
    {
      'value': 'peaking',
      'coerced': 'peaking',
      'label': 'Peaking',
      'glyph': 'M2 8 C5 8 7 2 10 2 C13 2 15 8 18 8',
    },
  ],
  'glyph': 'M2 8 C5 8 7 2 10 2 C13 2 15 8 18 8',
  'typeField': '${key}Type',
  'enabledField': '${key}Enabled',
  'frequencyField': '${key}FrequencyHz',
  'gainField': '${key}GainDb',
  'qField': '${key}Q',
  'resetPatch': <String, Object?>{},
};

final _models = <String, Object?>{
  'transform': {
    'itemIds': ['v', 't', 's'],
    'mediaItemIds': ['v'],
    'paintableItemIds': ['v', 't', 's'],
    'x': null,
    'y': 0,
    'width': 1920,
    'height': null,
    'rotation': null,
    'anchorX': 960,
    'anchorY': 540,
    'flipHorizontal': null,
    'flipVertical': false,
    'aspectLocked': false,
    'opacity': null,
    'opacityRaw': null,
    'cornerRadius': 0,
    'blendMode': null,
    'hasShapeMask': false,
  },
  'video': {
    'videoItemIds': ['v'],
    'cropItemIds': ['v'],
    'projectFps': 30,
    'speed': 1,
    'frameRate': 30,
    'fadeIn': 0,
    'fadeOut': null,
    'crop': {
      'cropLeft': 0,
      'cropRight': null,
      'cropTop': 0,
      'cropBottom': 0,
      'cropSoftness': 0,
    },
    'cropValues': {
      'cropLeft': {'v': 0},
    },
    'maxWidth': 1920,
    'maxHeight': 1080,
    'maxSoftness': 1080,
  },
  'cornerPin': {
    'itemId': 'v',
    'topLeft': [0, 0],
    'topRight': [10, 0],
    'bottomRight': [0, 0],
    'bottomLeft': [0, 0],
    'hasAnyOffset': true,
    'editing': false,
  },
  'text': {
    'itemIds': ['t'],
    'onlyText': false,
    'shared': {
      'text': 'Hello',
      'fontSize': 60,
      'fontFamily': 'Inter',
      'fontWeight': 'normal',
      'fontStyle': 'normal',
      'underline': false,
      'color': '#ffffff',
      'textStylePresetId': 'lower-third',
      'textStyleScale': 1,
      'backgroundColor': '',
      'backgroundRadius': 0,
      'textAlign': 'center',
      'verticalAlign': 'middle',
      'letterSpacing': 0,
      'lineHeight': 1.2,
      'textPadding': 16,
      'shadowColor': '',
      'shadowOffsetX': 0,
      'shadowOffsetY': 0,
      'shadowBlur': 0,
      'strokeColor': '',
      'strokeWidth': null,
    },
    'hasStructuredSpans': true,
    'activeSpanCount': 2,
    'spans': [
      {
        'text': 'Eyebrow',
        'label': 'Eyebrow',
        'placeholder': 'Eyebrow text',
        'rows': 1,
        'allowItalic': true,
        'fontFamily': 'Inter',
        'fontSize': 24,
        'fontWeight': 'medium',
        'letterSpacing': 0,
        'color': '#ffffff',
        'italic': false,
        'underline': false,
      },
    ],
    'weights': [
      {'value': 'normal', 'label': 'Regular'},
      {'value': 'bold', 'label': 'Bold'},
    ],
    'fontPreviewText': 'Hello',
    'backgroundColor': '#000000',
    'hasAnyBackground': false,
    'current': {'fontSize': 60},
  },
  'shape': {
    'itemIds': ['s'],
    'shared': {
      'shapeType': 'star',
      'fillColor': '#3b82f6',
      'fillEnabled': true,
      'fillType': 'linear',
      'gradientStartColor': '#3b82f6',
      'gradientEndColor': '#8b5cf6',
      'gradientAngle': 0,
      'strokeColor': '#ffffff',
      'strokeWidth': 2,
      'strokeEnabled': true,
      'strokeLineCap': 'butt',
      'strokeLineJoin': 'miter',
      'strokeMiterLimit': 4,
      'cornerRadius': 0,
      'direction': 'up',
      'points': 5,
      'innerRadius': 0.5,
      'trimPathStart': 0,
      'trimPathEnd': 100,
      'trimPathOffset': 0,
      'taperStartWidth': 100,
      'taperEndWidth': 100,
      'taperStartLength': 0,
      'taperEndLength': 0,
      'pathClosed': true,
      'isMask': null,
      'maskType': 'alpha',
      'maskFeather': 10,
      'maskOpacity': 100,
      'maskInvert': false,
    },
    'visibility': {
      'showFill': true,
      'showStroke': true,
      'showLineCap': true,
      'showLineJoin': true,
      'showTrimPaths': true,
      'showTaper': true,
      'showNoAppearanceNotice': true,
      'showPathClosure': false,
      'isMaskOnly': false,
    },
    'pathItemId': null,
    'editingPath': false,
    'selectedVertexIndex': null,
    'shapeTypes': [
      {'value': 'star', 'label': 'Star'},
    ],
  },
  'audio': {
    'itemIds': ['v'],
    'volume': null,
    'fadeIn': 0,
    'fadeOut': 0,
    'pitchSemitones': 0,
    'pitchCents': 0,
    'eq': {
      'enabled': true,
      'mixed': false,
      'presetId': 'flat',
      'presetPlaceholder': 'Preset',
      'disabled': false,
      'outputGainDb': 0,
      'curve': [
        [20, 0],
        [1000, 3],
        [19000, 0],
      ],
      'bands': [
        for (final (key, label) in [
          ('band1', 'B 1'),
          ('low', 'B 2'),
          ('lowMid', 'B 3'),
          ('highMid', 'B 4'),
          ('high', 'B 5'),
          ('band6', 'B 6'),
        ])
          _band(key, label),
      ],
    },
  },
  'effects': {
    'itemIds': ['v', 't', 's'],
    'hasAdjustment': true,
    'allEnabled': true,
    'effects': [
      {
        'id': 'e1',
        'type': 'gpu-blur',
        'enabled': true,
        'params': {
          'radius': 4,
          'mode': 'a',
          'tint': '#ffffff',
          'on': true,
          'caption': 'x',
        },
        'visible': ['radius', 'mode', 'tint', 'on', 'caption'],
        'keyframeProperties': {'radius': 'effect:gpu-blur:e1:radius'},
        'keyframeValues': {'radius': 4},
        'isDefault': false,
        'spatial': true,
        'editingOnCanvas': false,
      },
    ],
  },
  'gif': {
    'itemIds': ['v'],
    'speed': 1,
  },
  'keyframes': {'v': <Object?>[]},
  'animation': {
    'itemIds': ['v'],
    'firstItemId': 'v',
    'firstItemFrom': 0,
    'firstItemDuration': 60,
    'presets': [
      {'id': 'fade-in', 'label': 'Fade In', 'reason': null},
      {'id': 'pop-in', 'label': 'Pop In', 'reason': 'Not for text'},
    ],
    'manual': {
      'count': 2,
      'properties': ['Opacity'],
      'firstFrame': 0,
    },
    'trimmed': 1,
    'applications': [
      {'id': 'a1', 'name': 'Fade In', 'count': 2, 'firstFrame': 0},
    ],
  },
};

void main() {
  for (final (name, size) in [
    ('sidebar', const Size(1400, 900)),
    ('phone', const Size(390, 844)),
  ]) {
    testWidgets('every clip tab lays out in a $name', (tester) async {
      tester.view
        ..physicalSize = size
        ..devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final controller = EditorController();
      controller.ready.ignore();
      final backend = FakeBackend();
      final inspector = InspectorService(backend, controller.state);
      controller.services.registerSingleton(inspector);
      addTearDown(controller.dispose);
      controller.state.apply({
        'rev': 1,
        'slices': {
          'items': {
            'upsert': {
              'v': item('v', label: 'Beach.mp4').json,
              't': item('t', type: 'text', label: 'Hello').json,
              's': item('s', type: 'shape', label: 'Star').json,
              'x': item('x', type: 'adjustment').json,
            },
          },
          'selection': {
            'set': {
              'selectedItemIds': ['v', 't', 's', 'x'],
            },
          },
        },
      });
      inspector.catalog.value = _catalog;
      inspector.apply(_models);
      final width = size.width < 600 ? size.width : 320.0;
      await tester.pumpWidget(
        MaterialApp(
          theme: buildEditorTheme(
            EcTheme.dark,
            platform: size.width < 600
                ? TargetPlatform.android
                : TargetPlatform.macOS,
          ),
          home: EditorScope(
            controller: controller,
            child: Scaffold(
              body: Align(
                alignment: Alignment.topRight,
                child: SizedBox(width: width, child: const InspectorPanel()),
              ),
            ),
          ),
        ),
      );
      for (final tab in ClipTab.values) {
        inspector.clipTab.value = tab;
        await tester.pump();
        expect(tester.takeException(), isNull, reason: '$tab');
      }
      await tester.pump(const Duration(seconds: 1));
    });
  }

  testWidgets('the transition and marker panels lay out', (tester) async {
    tester.view
      ..physicalSize = const Size(1400, 900)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final controller = EditorController();
    controller.ready.ignore();
    final inspector = InspectorService(FakeBackend(), controller.state);
    controller.services.registerSingleton(inspector);
    addTearDown(controller.dispose);
    inspector.apply({
      'transition': {
        'id': 'tr',
        'fps': 30,
        'durationInFrames': 30,
        'minDuration': 1,
        'maxDuration': 60,
        'defaultDuration': 30,
        'alignment': 0.5,
        'placements': [
          {'value': 1, 'enabled': true},
          {'value': 0.5, 'enabled': true},
          {'value': 0, 'enabled': false},
        ],
        'timing': 'linear',
        'timings': ['linear', 'ease-in', 'ease-out', 'ease-in-out'],
        'hasDirection': true,
        'directions': ['from-left', 'from-right', 'from-top', 'from-bottom'],
        'direction': 'from-left',
        'presentation': 'fade',
        'presentationLabel': 'Fade',
        'groups': [
          {
            'title': 'Basic',
            'options': [
              {'value': 'fade', 'label': 'Fade', 'search': 'fade'},
            ],
          },
        ],
        'parameters': [
          {
            'key': 'k',
            'label': 'Softness',
            'type': 'number',
            'min': 0,
            'max': 1,
            'step': 0.01,
            'unit': null,
            'value': 0.5,
            'isDefault': false,
          },
          {
            'key': 'c',
            'label': 'Color',
            'type': 'color',
            'min': 0,
            'max': 1,
            'step': 1,
            'unit': null,
            'value': '#000000',
            'isDefault': true,
          },
        ],
      },
      'markers': {
        'markers': [
          {
            'id': 'm',
            'frame': 30,
            'label': null,
            'color': 'oklch(0.65 0.20 250)',
            'name': 'Marker 1',
            'defaultName': 'Marker 1',
          },
        ],
      },
    });
    Future<void> show(Map<String, Object?> selection) async {
      controller.state.apply({
        'rev': controller.state.rev + 1,
        'slices': {
          'timeline': {
            'set': {
              'markers': [
                {'id': 'm', 'frame': 30, 'color': 'oklch(0.65 0.20 250)'},
              ],
            },
          },
          'selection': {'set': selection},
        },
      });
      await tester.pump();
      expect(tester.takeException(), isNull);
    }

    await tester.pumpWidget(
      MaterialApp(
        theme: buildEditorTheme(EcTheme.dark, platform: TargetPlatform.macOS),
        home: EditorScope(
          controller: controller,
          child: const Scaffold(
            body: Align(
              alignment: Alignment.topRight,
              child: SizedBox(width: 320, child: InspectorPanel()),
            ),
          ),
        ),
      ),
    );
    await show({'selectedTransitionId': 'tr'});
    expect(find.text('Fade'), findsOneWidget);
    await show({'selectedTransitionId': null, 'selectedMarkerId': 'm'});
    expect(find.text('Marker 1'), findsWidgets);
    await tester.pump(const Duration(seconds: 1));
  });
}
