// SPDX-License-Identifier: MIT
//
// transcript-editor-panel.svelte: the selected clips' words (or every
// clip's), to read, search, select and cut. The page keeps the document
// (`library.transcript.*`), built from the engine's transcripts as the web
// builds it; the selection, search cursor and playhead highlight are here.
//
// A pointer clicks a word to jump there and drags to select; Shift extends.
// A finger taps a word to jump there and holds, then slides, to select.
// Delete or Backspace marks the selection for deletion, Ctrl/Cmd+Enter
// deletes what's marked, Ctrl/Cmd+C and X copy and cut words with their
// media.

import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../i18n/strings.dart';
import '../../models/timeline.dart';
import '../../widgets/kit.dart';
import 'library_service.dart';
import 'library_widgets.dart';
import 'media_actions.dart';

/// One word of the document.
class TranscriptWord {
  TranscriptWord(Json json)
    : key = json['key'] as String,
      text = json['text'] as String? ?? '',
      startFrame = (json['startFrame'] as num?)?.toInt() ?? 0,
      endFrame = (json['endFrame'] as num?)?.toInt() ?? 0,
      space = json['space'] == true,
      ignored = json['ignored'] == true;

  final String key;
  final String text;
  final int startFrame;
  final int endFrame;
  final bool space;
  final bool ignored;
}

/// The word under [frame], or -1 in a gap (`findActiveTokenIndex`).
int activeWord(List<TranscriptWord> words, int frame) {
  var lo = 0;
  var hi = words.length - 1;
  while (lo <= hi) {
    final mid = (lo + hi) >> 1;
    final word = words[mid];
    if (frame < word.startFrame) {
      hi = mid - 1;
    } else if (frame >= word.endFrame) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

/// `m:ss`, or `h:mm:ss` (transcript-segments.ts `formatTimecode`).
String transcriptTimecode(double seconds) {
  final whole = seconds < 0 ? 0 : seconds.floor();
  final h = whole ~/ 3600;
  final m = (whole % 3600) ~/ 60;
  final s = (whole % 60).toString().padLeft(2, '0');
  return h > 0 ? '$h:${m.toString().padLeft(2, '0')}:$s' : '$m:$s';
}

class _Segment {
  _Segment(Json json)
    : key = json['key'] as String,
      startFrame = (json['startFrame'] as num).toInt(),
      startSeconds = (json['startSeconds'] as num).toDouble(),
      first = (json['firstIndex'] as num).toInt(),
      last = (json['lastIndex'] as num).toInt(),
      clipStart = json['isClipStart'] == true;

  final String key;
  final int startFrame;
  final double startSeconds;
  final int first;
  final int last;
  final bool clipStart;
  final anchor = GlobalKey();
}

class TranscriptPanel extends StatefulWidget {
  const TranscriptPanel({super.key});

  @override
  State<TranscriptPanel> createState() => _TranscriptPanelState();
}

class _TranscriptPanelState extends State<TranscriptPanel> {
  final _scope = signal('selection');
  final _anchor = signal(-1);
  final _focusIndex = signal(-1);
  final _query = signal('');
  final _matches = signal<List<(int, int)>>(const []);
  final _approximate = signal(false);
  final _cursor = signal(-1);
  final _focus = FocusNode();
  final _body = GlobalKey();

  late final LibraryService _library;
  List<TranscriptWord> _words = const [];
  List<_Segment> _segments = const [];
  List<Computed<int>> _activeIn = const [];
  Json? _document;
  late final Computed<int> _active;
  final _stops = <void Function()>[];
  Timer? _search;

  @override
  void initState() {
    super.initState();
    _library = context.services<LibraryService>();
    final engine = context.engine;
    _active = computed(() {
      _library.transcript.value;
      return activeWord(_words, engine.currentFrame.value);
    });
    unawaited(_call('library.transcript.open', {'scope': _scope.value}));
    // Keeps the playing word in view.
    var last = -1;
    _stops.add(
      effect(() {
        final index = _active.value;
        if (!engine.isPlaying.value || index < 0 || index == last) return;
        last = index;
        final segment = _segmentOf(index);
        final target = segment?.anchor.currentContext;
        if (target != null) {
          unawaited(
            Scrollable.ensureVisible(
              target,
              alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
              duration: const Duration(milliseconds: 150),
            ),
          );
        }
      }),
    );
  }

  @override
  void dispose() {
    unawaited(_call('library.transcript.close'));
    _search?.cancel();
    for (final stop in _stops) {
      stop();
    }
    for (final c in _activeIn) {
      c.dispose();
    }
    _active.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<Object?> _call(String method, [Json? params]) async {
    try {
      return await _library.call(method, params);
    } catch (_) {
      return null;
    }
  }

  /// Rebuilds the words, paragraphs and per-paragraph highlights when the
  /// page sends a new document; the selection resets when the clips do.
  void _adopt(Json? document) {
    if (identical(document, _document)) return;
    final previous = _words;
    _document = document;
    _words = [
      for (final w in (document?['tokens'] as List?) ?? const [])
        TranscriptWord(w as Json),
    ];
    _segments = [
      for (final s in (document?['segments'] as List?) ?? const [])
        _Segment(s as Json),
    ];
    for (final c in _activeIn) {
      c.dispose();
    }
    _activeIn = [
      for (final segment in _segments)
        computed(() {
          final a = _active.value;
          return a >= segment.first && a <= segment.last ? a : -1;
        }),
    ];
    final same =
        previous.length == _words.length &&
        (previous.isEmpty || previous.first.key == _words.first.key);
    if (!same) {
      _anchor.value = -1;
      _focusIndex.value = -1;
      _cursor.value = -1;
    }
  }

  _Segment? _segmentOf(int index) {
    for (final segment in _segments) {
      if (index >= segment.first && index <= segment.last) return segment;
    }
    return null;
  }

  ({int lo, int hi})? get _range {
    final a = _anchor.value;
    final f = _focusIndex.value;
    if (a < 0 || f < 0) return null;
    return (lo: a < f ? a : f, hi: a < f ? f : a);
  }

  Json get _selection => {'anchor': _anchor.value, 'focus': _focusIndex.value};

  void _seek(int frame) => context.editor.seek(frame);

  void _press(int index, {bool extend = false}) {
    _focus.requestFocus();
    if (extend && _anchor.value >= 0) {
      _focusIndex.value = index;
    } else {
      batch(() {
        _anchor.value = index;
        _focusIndex.value = index;
      });
    }
    _seek(_words[index].startFrame);
  }

  /// The word under [global], found by hit testing the words' metadata.
  int? _wordAt(Offset global) {
    final box = _body.currentContext?.findRenderObject() as RenderBox?;
    if (box == null) return null;
    final result = BoxHitTestResult();
    box.hitTest(result, position: box.globalToLocal(global));
    for (final entry in result.path) {
      final target = entry.target;
      if (target is RenderMetaData && target.metaData is int) {
        return target.metaData as int;
      }
    }
    return null;
  }

  void _extendTo(Offset global) {
    final index = _wordAt(global);
    if (index != null) _focusIndex.value = index;
  }

  Future<void> _toggleIgnore() async {
    if (_range == null) return;
    await _call('library.transcript.toggleIgnore', _selection);
  }

  Future<void> _copy({required bool cut}) async {
    final range = _range;
    if (range == null) return;
    await Clipboard.setData(
      ClipboardData(
        text: [for (var i = range.lo; i <= range.hi; i++) _words[i].text]
            .join(' '),
      ),
    );
    final ok = await _call('library.transcript.copy', {
      ..._selection,
      'cut': cut,
    });
    if (cut && ok == true) {
      _anchor.value = -1;
      _focusIndex.value = -1;
    }
  }

  Future<void> _apply() async {
    await _call('library.transcript.apply');
    _anchor.value = -1;
    _focusIndex.value = -1;
  }

  void _searchFor(String query) {
    _query.value = query;
    _cursor.value = -1;
    _search?.cancel();
    if (query.trim().isEmpty) {
      _matches.value = const [];
      return;
    }
    _search = Timer(const Duration(milliseconds: 120), () async {
      final result =
          await _call('library.transcript.search', {'query': query}) as Json?;
      if (!mounted || _query.value != query) return;
      batch(() {
        _matches.value = [
          for (final span in (result?['spans'] as List?) ?? const [])
            (
              ((span as Json)['start'] as num).toInt(),
              (span['end'] as num).toInt(),
            ),
        ];
        _approximate.value = result?['approximate'] == true;
      });
    });
  }

  void _goToMatch(int target) {
    final matches = _matches.value;
    if (matches.isEmpty) return;
    final cursor =
        ((target % matches.length) + matches.length) % matches.length;
    final (start, end) = matches[cursor];
    if (start >= _words.length) return;
    batch(() {
      _anchor.value = start;
      _focusIndex.value = end;
      _cursor.value = cursor;
    });
    _seek(_words[start].startFrame);
    final target_ = _segmentOf(start)?.anchor.currentContext;
    if (target_ != null) {
      unawaited(Scrollable.ensureVisible(target_, alignment: 0.5));
    }
  }

  KeyEventResult _key(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    final keys = HardwareKeyboard.instance;
    final command = keys.isControlPressed || keys.isMetaPressed;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.delete ||
        key == LogicalKeyboardKey.backspace) {
      unawaited(_toggleIgnore());
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.enter && command) {
      unawaited(_apply());
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.escape) {
      _anchor.value = -1;
      _focusIndex.value = -1;
      return KeyEventResult.handled;
    }
    if (command &&
        (key == LogicalKeyboardKey.keyC || key == LogicalKeyboardKey.keyX)) {
      if (_range == null) return KeyEventResult.ignored;
      unawaited(_copy(cut: key == LogicalKeyboardKey.keyX));
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  Future<void> _transcribe(Json document) async {
    final values = await showTranscribeDialog(
      context,
      fileName: document['fileName'] as String? ?? '',
      hasTranscript: false,
      offerCaptions: false,
    );
    if (values != null) {
      await _call('library.transcript.transcribe', {'values': values});
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return Focus(
      focusNode: _focus,
      onKeyEvent: _key,
      child: SignalBuilder(
        builder: (context) {
          final document = _library.transcript.value;
          _adopt(document);
          final busy = document?['busy'] == true;
          final ignoredSpans =
              (document?['ignoredSpanCount'] as num?)?.toInt() ?? 0;
          final range = _range;
          final count = range == null ? 0 : range.hi - range.lo + 1;
          final allIgnored =
              range != null &&
              [for (var i = range.lo; i <= range.hi; i++) _words[i].ignored]
                  .every((ignored) => ignored);
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  border: Border(bottom: BorderSide(color: c.border)),
                ),
                child: Row(
                  spacing: 4,
                  children: [
                    for (final (value, key, fallback) in const [
                      ('selection', 'transcript.scopeSelection', 'Selection'),
                      ('project', 'transcript.scopeProject', 'Whole project'),
                    ])
                      Expanded(
                        child: _ScopeButton(
                          label: tx(context, key, fallback),
                          on: _scope.value == value,
                          onPressed: () {
                            _scope.value = value;
                            unawaited(
                              _call('library.transcript.scope', {
                                'scope': value,
                              }),
                            );
                          },
                        ),
                      ),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  border: Border(bottom: BorderSide(color: c.border)),
                ),
                child: Row(
                  spacing: 8,
                  children: [
                    Expanded(
                      child: SearchField(
                        value: _query.value,
                        filled: false,
                        placeholder: context.t('transcript.searchPlaceholder'),
                        onChanged: _searchFor,
                        onSubmitted: (_) => _goToMatch(_cursor.value + 1),
                      ),
                    ),
                    if (_query.value.trim().isNotEmpty) ...[
                      SizedBox(
                        width: 48,
                        child: Text(
                          '${_approximate.value && _matches.value.isNotEmpty ? '~' : ''}'
                          '${_matches.value.length}',
                          textAlign: TextAlign.right,
                          style: EcType.xs.copyWith(
                            color: c.mutedForeground,
                            fontFeatures: EcType.tabular,
                          ),
                        ),
                      ),
                      EcIconButton(
                        icon: LucideIcons.chevronDown,
                        label: context.t('transcript.nextMatch'),
                        dimension: context.density.isTouch ? 36 : 28,
                        iconSize: 14,
                        onPressed: _matches.value.isEmpty
                            ? null
                            : () => _goToMatch(_cursor.value + 1),
                      ),
                      EcIconButton(
                        icon: LucideIcons.chevronUp,
                        label: context.t('transcript.previousMatch'),
                        dimension: context.density.isTouch ? 36 : 28,
                        iconSize: 14,
                        onPressed: _matches.value.isEmpty
                            ? null
                            : () => _goToMatch(_cursor.value - 1),
                      ),
                    ],
                  ],
                ),
              ),
              Expanded(child: _content(context, document, busy)),
              if (ignoredSpans > 0)
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 6,
                  ),
                  decoration: BoxDecoration(
                    color: c.secondary.withValues(alpha: 0.3),
                    border: Border(top: BorderSide(color: c.border)),
                  ),
                  child: Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: 8,
                    runSpacing: 6,
                    children: [
                      Text(
                        tx(
                          context,
                          'transcript.pendingHidden',
                          '{{count}} marked for deletion · {{seconds}}s',
                          count: ignoredSpans,
                          params: {
                            'seconds':
                                ((document?['ignoredSeconds'] as num?) ?? 0)
                                    .toStringAsFixed(1),
                          },
                        ),
                        style: EcType.xs.copyWith(
                          color: c.foreground,
                          fontWeight: FontWeight.w500,
                          fontVariations: const [FontVariation('wght', 500)],
                        ),
                      ),
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        spacing: 6,
                        children: [
                          EcButton(
                            icon: LucideIcons.rotateCcw,
                            label: tx(
                              context,
                              'transcript.restoreAll',
                              'Restore all',
                            ),
                            variant: EcButtonVariant.ghost,
                            size: EcButtonSize.sm,
                            onPressed: () =>
                                _call('library.transcript.restoreAll'),
                          ),
                          EcButton(
                            icon: LucideIcons.trash2,
                            label: tx(
                              context,
                              'transcript.applyEdits',
                              'Delete marked',
                            ),
                            size: EcButtonSize.sm,
                            onPressed: _apply,
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: c.border)),
                ),
                child: Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    Text(
                      count > 0
                          ? context.t('transcript.wordsSelected', count: count)
                          : tx(
                              context,
                              'transcript.ignoreHint',
                              context.density.isTouch
                                  ? 'Hold and slide over words to select them'
                                  : 'Select words, then Backspace to mark them for deletion',
                            ),
                      style: EcType.xs.copyWith(color: c.mutedForeground),
                    ),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      spacing: 6,
                      children: [
                        EcButton(
                          icon: LucideIcons.copy,
                          label: tx(context, 'transcript.copy', 'Copy'),
                          tooltip: tx(
                            context,
                            'transcript.copyHint',
                            'Copy words (paste onto the timeline with Ctrl+V)',
                          ),
                          variant: EcButtonVariant.ghost,
                          size: EcButtonSize.sm,
                          onPressed: count == 0
                              ? null
                              : () => _copy(cut: false),
                        ),
                        EcButton(
                          icon: LucideIcons.scissors,
                          label: tx(context, 'transcript.cut', 'Cut'),
                          variant: EcButtonVariant.ghost,
                          size: EcButtonSize.sm,
                          onPressed: count == 0 ? null : () => _copy(cut: true),
                        ),
                        EcButton(
                          icon: allIgnored
                              ? LucideIcons.undo2
                              : LucideIcons.trash2,
                          label: allIgnored
                              ? tx(
                                  context,
                                  'transcript.restoreSelection',
                                  'Restore',
                                )
                              : tx(
                                  context,
                                  'transcript.ignoreSelection',
                                  'Mark for delete',
                                ),
                          variant: EcButtonVariant.secondary,
                          size: EcButtonSize.sm,
                          onPressed: count == 0 ? null : _toggleIgnore,
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _content(BuildContext context, Json? document, bool busy) {
    final c = context.ec.colors;
    Widget centered(List<Widget> children) => Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          spacing: 8,
          children: children,
        ),
      ),
    );
    final icon = Icon(
      LucideIcons.captions,
      size: 32,
      color: c.mutedForeground.withValues(alpha: 0.6),
    );
    if (document == null || (document['clipCount'] as num? ?? 0) == 0) {
      return centered([
        icon,
        Text(
          _scope.value == 'project'
              ? tx(
                  context,
                  'transcript.emptyProject',
                  'No video or audio clips in this project yet.',
                )
              : context.t('transcript.emptySelection'),
          textAlign: TextAlign.center,
          style: EcType.sm.copyWith(color: c.mutedForeground),
        ),
      ]);
    }
    final needs = (document['needsTranscription'] as num? ?? 0) > 0;
    final error = document['error'] as String?;
    if (needs && _words.isEmpty) {
      return centered([
        icon,
        Text(
          error != null
              ? context.t('transcript.transcriptionFailed')
              : context.t('transcript.noTranscript'),
          textAlign: TextAlign.center,
          style: EcType.sm.copyWith(color: c.mutedForeground),
        ),
        if (error != null)
          Text(
            error,
            textAlign: TextAlign.center,
            style: EcType.xs.copyWith(color: c.destructive, height: 1.6),
          ),
        const SizedBox(height: 4),
        if (busy)
          EcButton(
            size: EcButtonSize.sm,
            onPressed: () => _call('library.transcript.cancel'),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              spacing: 6,
              children: [
                Spinner(size: 14, color: c.primaryForeground),
                Text(context.t('transcript.transcribing')),
              ],
            ),
          )
        else
          EcButton(
            size: EcButtonSize.sm,
            label: error != null
                ? context.t('transcript.tryAgain')
                : context.t('transcript.generate'),
            onPressed: () => _transcribe(document),
          ),
      ]);
    }
    if (_words.isEmpty && busy) {
      return Center(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          spacing: 8,
          children: [
            const Spinner(),
            Text(
              context.t('transcript.loading'),
              style: EcType.sm.copyWith(color: c.mutedForeground),
            ),
          ],
        ),
      );
    }
    final coverage = document['coverage'] as Json?;
    final touch = context.density.isTouch;
    return Listener(
      // A mouse drags out a selection; a finger holds first, below.
      onPointerMove: (event) {
        if (event.kind == PointerDeviceKind.mouse &&
            event.buttons == kPrimaryButton &&
            _anchor.value >= 0) {
          _extendTo(event.position);
        }
      },
      child: GestureDetector(
        onLongPressStart: touch
            ? (details) {
                final index = _wordAt(details.globalPosition);
                if (index == null) return;
                HapticFeedback.selectionClick();
                _press(index);
              }
            : null,
        onLongPressMoveUpdate: touch
            ? (details) => _extendTo(details.globalPosition)
            : null,
        child: EcScrollArea(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Center(
            child: ConstrainedBox(
              key: _body,
              constraints: const BoxConstraints(maxWidth: 560),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (coverage != null)
                    _Coverage(
                      start: (coverage['start'] as num).toDouble(),
                      end: (coverage['end'] as num).toDouble(),
                    ),
                  for (final (i, segment) in _segments.indexed)
                    _SegmentView(
                      key: segment.anchor,
                      segment: segment,
                      words: _words,
                      active: _activeIn[i],
                      range: _range,
                      matches: _matches.value,
                      approximate: _approximate.value,
                      onSeek: _seek,
                      onWord: (index) => _press(
                        index,
                        extend: HardwareKeyboard.instance.isShiftPressed,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ScopeButton extends StatelessWidget {
  const _ScopeButton({
    required this.label,
    required this.on,
    required this.onPressed,
  });

  final String label;
  final bool on;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return EcPressable(
      onPressed: onPressed,
      toggled: on,
      borderRadius: BorderRadius.circular(ec.radii.md),
      semanticLabel: label,
      builder: (context, interaction) => SignalBuilder(
        builder: (context) {
          final hot = interaction.hovered.value;
          return Container(
            alignment: Alignment.center,
            padding: EdgeInsets.symmetric(
              horizontal: 8,
              vertical: context.density.isTouch ? 8 : 4,
            ),
            decoration: BoxDecoration(
              color: on
                  ? c.primary
                  : c.secondary.withValues(alpha: hot ? 0.6 : 0.3),
              borderRadius: BorderRadius.circular(ec.radii.md),
            ),
            child: Text(
              label,
              style: EcType.xs.copyWith(
                fontWeight: FontWeight.w500,
                fontVariations: const [FontVariation('wght', 500)],
                color: on
                    ? c.primaryForeground
                    : hot
                    ? c.foreground
                    : c.mutedForeground,
              ),
            ),
          );
        },
      ),
    );
  }
}

class _Coverage extends StatelessWidget {
  const _Coverage({required this.start, required this.end});

  final double start;
  final double end;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: c.secondary.withValues(alpha: 0.3),
        borderRadius: BorderRadius.circular(ec.radii.md),
        border: Border.all(color: c.border.withValues(alpha: 0.7)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 8,
        children: [
          const Padding(
            padding: EdgeInsets.only(top: 2),
            child: Icon(
              LucideIcons.circleCheck,
              size: 14,
              color: TwColors.emerald500,
            ),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  context.t('transcript.sourceAnalyzed'),
                  style: EcType.xs.copyWith(
                    color: c.foreground,
                    fontWeight: FontWeight.w500,
                    fontVariations: const [FontVariation('wght', 500)],
                  ),
                ),
                Text(
                  context.t(
                    'transcript.detectedRange',
                    params: {
                      'start': transcriptTimecode(start),
                      'end': transcriptTimecode(end),
                    },
                  ),
                  style: ecText(11, height: 16 / 11, color: c.mutedForeground),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// One timestamped paragraph (`TranscriptSegmentRow`). Only the paragraphs
/// gaining or losing the playing word rebuild as it moves.
class _SegmentView extends StatelessWidget {
  const _SegmentView({
    super.key,
    required this.segment,
    required this.words,
    required this.active,
    required this.range,
    required this.matches,
    required this.approximate,
    required this.onSeek,
    required this.onWord,
  });

  final _Segment segment;
  final List<TranscriptWord> words;
  final ReadonlySignal<int> active;
  final ({int lo, int hi})? range;
  final List<(int, int)> matches;
  final bool approximate;
  final ValueChanged<int> onSeek;
  final ValueChanged<int> onWord;

  bool _matched(int index) {
    for (final (start, end) in matches) {
      if (index >= start && index <= end) return true;
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final style = ecText(13, height: 28 / 13);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (segment.clipStart)
          Padding(
            padding: const EdgeInsets.only(top: 16, bottom: 4),
            child: Row(
              spacing: 8,
              children: [
                Expanded(child: Container(height: 1, color: c.border)),
                Text(
                  tx(
                    context,
                    'transcript.boundaryClip',
                    'New clip',
                  ).toUpperCase(),
                  style: ecText(
                    10,
                    weight: 500,
                    tracking: EcTailwind.trackingWider,
                    color: c.mutedForeground,
                  ),
                ),
                Expanded(child: Container(height: 1, color: c.border)),
              ],
            ),
          ),
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 12,
            children: [
              SizedBox(
                width: 48,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => onSeek(segment.startFrame),
                  child: Semantics(
                    button: true,
                    label: tx(
                      context,
                      'transcript.jumpTo',
                      'Jump to {{time}}',
                      params: {
                        'time': transcriptTimecode(segment.startSeconds),
                      },
                    ),
                    child: Text(
                      transcriptTimecode(segment.startSeconds),
                      textAlign: TextAlign.right,
                      style: ecText(
                        11,
                        mono: true,
                        height: 28 / 11,
                        features: EcType.tabular,
                        color: c.mutedForeground.withValues(alpha: 0.7),
                      ),
                    ),
                  ),
                ),
              ),
              Expanded(
                child: SignalBuilder(
                  builder: (context) {
                    final playing = active.value;
                    return Wrap(
                      children: [
                        for (var i = segment.first; i <= segment.last; i++)
                          _word(context, i, playing, style),
                      ],
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _word(BuildContext context, int index, int playing, TextStyle style) {
    final c = context.ec.colors;
    final word = words[index];
    final selected = range != null && index >= range!.lo && index <= range!.hi;
    final isActive = index == playing;
    final matched = !selected && !isActive && _matched(index);
    final (Color? fill, Color ink) = selected
        ? (c.primary, c.primaryForeground)
        : isActive
        ? (TwColors.yellow300, TwColors.neutral900)
        : (null, c.foreground.withValues(alpha: matched ? 1 : 0.85));
    return MetaData(
      metaData: index,
      behavior: HitTestBehavior.opaque,
      child: GestureDetector(
        onTap: () => onWord(index),
        child: Opacity(
          opacity: word.ignored ? 0.45 : 1,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 2),
            decoration: BoxDecoration(
              color: fill,
              borderRadius: BorderRadius.circular(EcRadii.rounded),
              border: matched
                  ? Border.all(
                      color: TwColors.amber500.withValues(
                        alpha: approximate ? 0.4 : 0.7,
                      ),
                    )
                  : null,
            ),
            child: Text(
              word.space ? '${word.text} ' : word.text,
              style: style.copyWith(
                color: ink,
                decoration: word.ignored ? TextDecoration.lineThrough : null,
                decorationColor: ink,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
