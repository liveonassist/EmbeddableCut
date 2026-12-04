// SPDX-License-Identifier: MIT
//
// The web's shortcuts for what the timeline owns (engine/src/config/hotkeys.ts
// `HOTKEYS`), with the user's overrides from the settings store and the
// feature gates that unassign them (ui/src/extensions/features.ts
// `FEATURE_HOTKEYS`). Bindings are the web's strings: `mod+shift+z`.

import 'package:flutter/foundation.dart'
    show defaultTargetPlatform, TargetPlatform;
import 'package:flutter/services.dart';
import 'package:signals/signals.dart';

import '../../engine/engine_state.dart';
import '../../host/customization.dart';

/// `HOTKEYS`: the ones the timeline handles.
const timelineHotkeyDefaults = {
  'PLAY_PAUSE': 'space',
  'PREVIOUS_FRAME': 'left',
  'NEXT_FRAME': 'right',
  'GO_TO_START': 'home',
  'GO_TO_END': 'end',
  'NEXT_SNAP_POINT': 'down',
  'PREVIOUS_SNAP_POINT': 'up',
  'SPLIT_AT_PLAYHEAD_ALT': 'alt+c',
  'JOIN_ITEMS': 'shift+j',
  'DELETE_SELECTED': 'delete',
  'DELETE_SELECTED_ALT': 'backspace',
  'RIPPLE_DELETE': 'mod+delete',
  'RIPPLE_DELETE_ALT': 'mod+backspace',
  'FREEZE_FRAME': 'shift+f',
  'LINK_AUDIO_VIDEO': 'mod+alt+l',
  'UNLINK_AUDIO_VIDEO': 'alt+shift+l',
  'TOGGLE_LINKED_SELECTION': 'shift+l',
  'UNDO': 'mod+z',
  'REDO': 'mod+shift+z',
  'ZOOM_IN': 'mod+equal',
  'ZOOM_OUT': 'mod+minus',
  'ZOOM_TO_FIT': 'backslash',
  'ZOOM_TO_100': 'shift+backslash',
  'ZOOM_TO_100_ALT': 'mod+0',
  'COPY': 'mod+c',
  'CUT': 'mod+x',
  'PASTE': 'mod+v',
  'SELECTION_TOOL': 'v',
  'TRIM_EDIT_TOOL': 't',
  'RAZOR_TOOL': 'c',
  'SPLIT_AT_CURSOR': 'shift+c',
  'RATE_STRETCH_TOOL': 'r',
  'TOGGLE_SNAP': 's',
  'ADD_MARKER': 'm',
  'REMOVE_MARKER': 'shift+m',
  'PREVIOUS_MARKER': 'bracketleft',
  'NEXT_MARKER': 'bracketright',
  'MARK_IN': 'i',
  'MARK_OUT': 'o',
  'CLEAR_IN_OUT': 'alt+x',
};

/// `FEATURE_HOTKEYS`, for the timeline's.
const _featureHotkeys = {
  'timeline.trim-tool': ['TRIM_EDIT_TOOL'],
  'timeline.razor': ['RAZOR_TOOL', 'SPLIT_AT_CURSOR', 'SPLIT_AT_PLAYHEAD_ALT'],
  'timeline.rate-stretch': ['RATE_STRETCH_TOOL'],
  'timeline.history': ['UNDO', 'REDO'],
  'timeline.in-out': ['MARK_IN', 'MARK_OUT', 'CLEAR_IN_OUT'],
  'timeline.markers': ['ADD_MARKER', 'REMOVE_MARKER'],
  'timeline.snap': ['TOGGLE_SNAP'],
  'timeline.linked-selection': ['TOGGLE_LINKED_SELECTION'],
  'clip.delete': ['DELETE_SELECTED', 'DELETE_SELECTED_ALT', 'CUT'],
  'clip.clipboard': ['COPY', 'CUT', 'PASTE'],
  'clip.ripple-delete': ['RIPPLE_DELETE', 'RIPPLE_DELETE_ALT'],
  'clip.join': ['JOIN_ITEMS'],
  'clip.link': ['LINK_AUDIO_VIDEO', 'UNLINK_AUDIO_VIDEO'],
  'clip.freeze-frame': ['FREEZE_FRAME'],
};

const _modifiers = ['mod', 'alt', 'shift'];

/// `normalizeHotkeyBinding`, enough for overrides: lower case, aliases,
/// modifiers in `mod+alt+shift` order.
String normalizeBinding(String binding) {
  const aliases = {
    'cmd': 'mod',
    'command': 'mod',
    'ctrl': 'mod',
    'control': 'mod',
    'option': 'alt',
    'return': 'enter',
    'esc': 'escape',
    'del': 'delete',
    '=': 'equal',
    'equals': 'equal',
    '-': 'minus',
    'arrowleft': 'left',
    'arrowright': 'right',
    'arrowup': 'up',
    'arrowdown': 'down',
  };
  final tokens = binding
      .toLowerCase()
      .split('+')
      .map((t) => t.trim())
      .where((t) => t.isNotEmpty)
      .map((t) => aliases[t] ?? t)
      .toSet()
      .toList();
  final mods = [
    for (final m in _modifiers)
      if (tokens.contains(m)) m,
  ];
  final keys = [
    for (final t in tokens)
      if (!_modifiers.contains(t)) t,
  ];
  return [...mods, ...keys].join('+');
}

final _physicalTokens = <PhysicalKeyboardKey, String>{
  for (var i = 0; i < 26; i++)
    PhysicalKeyboardKey.findKeyByCode(0x00070004 + i)!: String.fromCharCode(
      0x61 + i,
    ),
  PhysicalKeyboardKey.digit1: '1',
  PhysicalKeyboardKey.digit2: '2',
  PhysicalKeyboardKey.digit3: '3',
  PhysicalKeyboardKey.digit4: '4',
  PhysicalKeyboardKey.digit5: '5',
  PhysicalKeyboardKey.digit6: '6',
  PhysicalKeyboardKey.digit7: '7',
  PhysicalKeyboardKey.digit8: '8',
  PhysicalKeyboardKey.digit9: '9',
  PhysicalKeyboardKey.digit0: '0',
  PhysicalKeyboardKey.space: 'space',
  PhysicalKeyboardKey.arrowLeft: 'left',
  PhysicalKeyboardKey.arrowRight: 'right',
  PhysicalKeyboardKey.arrowUp: 'up',
  PhysicalKeyboardKey.arrowDown: 'down',
  PhysicalKeyboardKey.home: 'home',
  PhysicalKeyboardKey.end: 'end',
  PhysicalKeyboardKey.delete: 'delete',
  PhysicalKeyboardKey.backspace: 'backspace',
  PhysicalKeyboardKey.escape: 'escape',
  PhysicalKeyboardKey.enter: 'enter',
  PhysicalKeyboardKey.tab: 'tab',
  PhysicalKeyboardKey.equal: 'equal',
  PhysicalKeyboardKey.minus: 'minus',
  PhysicalKeyboardKey.backslash: 'backslash',
  PhysicalKeyboardKey.bracketLeft: 'bracketleft',
  PhysicalKeyboardKey.bracketRight: 'bracketright',
  PhysicalKeyboardKey.comma: 'comma',
  PhysicalKeyboardKey.period: 'period',
  PhysicalKeyboardKey.slash: 'slash',
  PhysicalKeyboardKey.semicolon: 'semicolon',
  PhysicalKeyboardKey.quote: 'quote',
  PhysicalKeyboardKey.backquote: 'backquote',
};

/// A key press as a binding string, by the key's place on the keyboard as
/// the web reads `event.code`. `mod` is Cmd on Apple platforms, Ctrl
/// elsewhere.
String? bindingOf(KeyEvent event, HardwareKeyboard keyboard) {
  final token = _physicalTokens[event.physicalKey];
  if (token == null) return null;
  final apple =
      defaultTargetPlatform == TargetPlatform.macOS ||
      defaultTargetPlatform == TargetPlatform.iOS;
  final mod = apple ? keyboard.isMetaPressed : keyboard.isControlPressed;
  return [
    if (mod) 'mod',
    if (keyboard.isAltPressed) 'alt',
    if (keyboard.isShiftPressed) 'shift',
    token,
  ].join('+');
}

/// The resolved bindings (`useResolvedHotkeys`).
class TimelineHotkeys {
  TimelineHotkeys(this.engine, this.features);

  final EngineState engine;
  final ReadonlySignal<EditorFeatures> features;

  late final bindings = computed(() {
    final overrides =
        (engine.settings.value['hotkeyOverrides'] as Map?)
            ?.cast<String, Object?>() ??
        const {};
    final gates = features.value;
    final result = <String, String>{};
    for (final MapEntry(:key, :value) in timelineHotkeyDefaults.entries) {
      final override = overrides[key];
      result[key] = normalizeBinding(override is String ? override : value);
    }
    for (final MapEntry(key: feature, value: keys) in _featureHotkeys.entries) {
      if (gates.mode(feature) != FeatureMode.on) {
        for (final key in keys) {
          result[key] = '';
        }
      }
    }
    return result;
  });

  /// The binding for [hotkey], or '' when it has none.
  String binding(String hotkey) => bindings.peek()[hotkey] ?? '';

  /// Every hotkey bound to [binding].
  List<String> actionsFor(String binding) => [
    for (final MapEntry(:key, :value) in bindings.peek().entries)
      if (value.isNotEmpty && value == binding) key,
  ];
}
