// SPDX-License-Identifier: MIT
//
// The export dialog (ui/src/features/export/components/export-dialog.svelte):
// settings, progress with cancel, and the result. The page derives what the
// web dialog derives (codec support, presets, smart copy, preflight; see
// `export.*` in library-methods.ts) and renders the way the web's Export
// does; this draws it, as a dialog on wide windows and a sheet on phones.
//
// The web's render queue ("Add to queue") isn't here: it renders jobs in the
// background into the workspace's exports folder, which a device's editor
// has no panel for.

import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;
import 'package:signals_flutter/signals_flutter.dart';

import '../../controller.dart';
import '../../editor_scope.dart';
import '../../engine/bridge_client.dart';
import '../../engine/engine_host.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../models/timeline.dart';
import '../../widgets/kit.dart';
import '../library/library_models.dart';
import '../library/library_widgets.dart';
import '../shell/timecode.dart';
import 'deliver.dart';

enum ExportView { settings, progress, complete, error, cancelled }

/// `formatTime` (export-format.ts).
String formatRuntime(num seconds) {
  if (seconds < 60) return '${seconds.round()}s';
  return '${seconds ~/ 60}m ${(seconds % 60).round()}s';
}

/// One run of the dialog: its settings, what the page derives from them,
/// and the render.
class ExportFlow {
  ExportFlow(this._editor, this._host, this._toaster);

  final EditorController _editor;
  final EngineHost _host;
  final EcToaster _toaster;

  /// The dialog's state, as `export.describe` takes it.
  final state = signal<Json>(const {});
  final info = signal<Json?>(null);
  final view = signal(ExportView.settings);
  final progress = signal<Json?>(null);
  final elapsed = signal(0);
  final error = signal<String?>(null);
  final result = signal<ExportResult?>(null);
  final sidecar = signal<(File, String)?>(null);
  final delivering = signal(false);

  var _asked = 0;

  /// The host's `deliver` took the file: it's the host's to keep or delete.
  var _handedOver = false;
  Timer? _clock;
  final _stops = <void Function()>[];
  final _files = <File>[];

  Future<Object?> _call(String method, [Object? params]) async {
    await _host.ready;
    return _host.bridge.call(method, params);
  }

  Future<void> open() async {
    state.value = (await _call('export.defaults'))! as Json;
    _stops.add(
      effect(() {
        final current = state.value;
        unawaited(_describe(current));
      }),
    );
  }

  Future<void> _describe(Json current) async {
    if (current.isEmpty) return;
    final asked = ++_asked;
    try {
      final described = await _call('export.describe', current) as Json?;
      if (asked != _asked || described == null) return;
      final corrections = (described['corrections'] as Json?) ?? const {};
      info.value = described;
      // The dialog moves to a container and codec this device can encode.
      if (corrections.isNotEmpty) {
        final settings = {...(current['settings'] as Json? ?? const {})};
        if (corrections['codec'] case final codec?) settings['codec'] = codec;
        state.value = {
          ...current,
          'container': ?corrections['container'],
          'settings': settings,
        };
      }
    } on BridgeException catch (failure) {
      if (asked == _asked) {
        info.value = {...?info.value, 'describeError': failure.message};
      }
    }
  }

  void update(Json changes) => state.value = {...state.value, ...changes};

  void updateSettings(Json changes) => update({
    'settings': {...(state.value['settings'] as Json? ?? const {}), ...changes},
  });

  Future<void> start() async {
    batch(() {
      view.value = ExportView.progress;
      progress.value = null;
      elapsed.value = 0;
      error.value = null;
    });
    final started = DateTime.now();
    _clock = Timer.periodic(const Duration(seconds: 1), (_) {
      elapsed.value = DateTime.now().difference(started).inSeconds;
    });
    final stop = _host.bridge.on(
      'exportDialogProgress',
      (payload) => progress.value = payload as Json?,
    );
    try {
      final done = await _call('export.start', state.value) as Json?;
      if (done == null || done['cancelled'] == true) {
        view.value = ExportView.cancelled;
        return;
      }
      final file = await _host.server.take(
        done['ref']! as String,
        fileName: done['fileName'] as String?,
      );
      _files.add(file);
      final fileName = done['fileName'] as String? ?? p.basename(file.path);
      final subtitles = done['subtitles'] as Json?;
      if (subtitles != null) {
        final name = '${p.basenameWithoutExtension(fileName)}.srt';
        final srt = File(
          p.join(file.parent.path, '${p.basename(file.path)}.srt'),
        );
        await srt.writeAsString(subtitles['content'] as String? ?? '');
        _files.add(srt);
        sidecar.value = (srt, name);
      }
      batch(() {
        result.value = ExportResult(
          file: file,
          fileName: fileName,
          mimeType: done['mimeType'] as String? ?? 'video/mp4',
          durationSeconds: (done['durationSeconds'] as num?)?.toDouble() ?? 0,
          settings: (state.value['settings'] as Json?) ?? const {},
          warnings: const [],
        );
        view.value = ExportView.complete;
      });
    } on BridgeException catch (failure) {
      batch(() {
        error.value = failure.message;
        view.value = ExportView.error;
      });
    } finally {
      stop();
      _clock?.cancel();
    }
  }

  Future<void> cancel() async {
    try {
      await _call('export.cancel');
    } on BridgeException {
      // Gone already.
    }
  }

  /// The complete view's Download: the host's `deliver`, else share or save.
  Future<void> deliver(HostAction<ExportResult>? action, Rect? origin) async {
    final done = result.value;
    if (done == null || delivering.value) return;
    delivering.value = true;
    try {
      if (action != null) {
        _handedOver = true;
        await action.run(_editor, done);
      } else {
        await deliverFile(
          done.file,
          fileName: done.fileName,
          mimeType: done.mimeType,
          extras: [?sidecar.value],
          origin: origin,
        );
      }
    } catch (failure) {
      _toaster.error('$failure');
    } finally {
      delivering.value = false;
    }
  }

  void dispose() {
    _clock?.cancel();
    for (final stop in _stops) {
      stop();
    }
    if (view.value == ExportView.progress) unawaited(cancel());
    // Shared or saved files were copied; one the host's `deliver` took is
    // its own.
    if (!_handedOver) {
      for (final file in _files) {
        unawaited(file.delete().catchError((_) => file));
      }
    }
  }
}

/// The project and its local media in one file (`toolbar.downloadProjectZip`):
/// the host's `exportBundle`, else shared or saved.
Future<void> exportBundle(BuildContext context) async {
  final editor = context.editor;
  final customization = context.services<EditorCustomization>();
  final toaster = context.services<EcToaster>();
  final action = customization.actions.value.exportBundle;
  if (action != null) return action.run(editor, null);
  final box = context.findRenderObject() as RenderBox?;
  final origin = box == null ? null : box.localToGlobal(Offset.zero) & box.size;
  final name = editor.state.project.value?.name.trim();
  final loading = toaster.loading(context.t('toolbar.downloadProjectZip'));
  try {
    final file = await editor.toBundle();
    toaster.dismiss(loading);
    await deliverFile(
      file,
      fileName: '${name == null || name.isEmpty ? 'project' : name}.zip',
      mimeType: 'application/zip',
      origin: origin,
    );
    unawaited(file.delete().catchError((_) => file));
  } catch (failure) {
    toaster.update(loading, title: '$failure', type: EcToastType.error);
  }
}

/// The editor's export flow: settings, progress, and the file. A sheet on a
/// phone, the web's dialog elsewhere.
Future<void> showExportSheet(BuildContext context) async {
  final editor = context.editor;
  final flow = ExportFlow(
    editor,
    context.services<EngineHost>(),
    context.services<EcToaster>(),
  );
  try {
    await flow.open();
  } catch (failure) {
    if (context.mounted) {
      context.services<EcToaster>().error('$failure');
    }
    flow.dispose();
    return;
  }
  if (!context.mounted) return flow.dispose();
  final scope = EditorScope.of(context);
  Widget body(BuildContext context, {required bool sheet}) => EditorScope(
    controller: scope,
    child: SignalBuilder(
      builder: (context) => PopScope(
        canPop: flow.view.value != ExportView.progress,
        child: _ExportBody(flow: flow, sheet: sheet),
      ),
    ),
  );
  try {
    if (context.prefersSheets) {
      final ec = context.ec;
      await showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        useSafeArea: true,
        enableDrag: false,
        backgroundColor: ec.colors.popover,
        barrierColor: ecBlack.withValues(alpha: 0.5),
        elevation: 0,
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.92,
        ),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(
            top: Radius.circular(ec.radii.lg),
          ),
          side: BorderSide(color: ec.colors.border),
        ),
        sheetAnimationStyle: AnimationStyle(
          duration: EcMotion.of(context, EcMotion.sheet),
          reverseDuration: EcMotion.of(context, EcMotion.sheet),
          curve: EcMotion.sheetCurve,
          reverseCurve: EcMotion.sheetCurve.flipped,
        ),
        builder: (context) => body(context, sheet: true),
      );
    } else {
      final duration = EcMotion.of(context, EcMotion.dialog);
      final themes = ecCaptureThemes(context, Navigator.of(context));
      await showGeneralDialog<void>(
        context: context,
        barrierDismissible: true,
        barrierLabel: MaterialLocalizations.of(context)
            .modalBarrierDismissLabel,
        barrierColor: ecBlack.withValues(alpha: 0.8),
        transitionDuration: duration,
        // A tablet's or unfolded phone's dialog can reach the system bars.
        pageBuilder: (context, _, _) => SafeArea(
          child: themes.wrap(
            Builder(builder: (context) => body(context, sheet: false)),
          ),
        ),
        transitionBuilder: (context, animation, _, child) {
          final eased = CurvedAnimation(
            parent: animation,
            curve: EcMotion.overlayCurve,
          );
          return FadeTransition(
            opacity: eased,
            child: ScaleTransition(
              scale: Tween(
                begin: EcMotion.overlayScale,
                end: 1.0,
              ).animate(eased),
              child: child,
            ),
          );
        },
      );
    }
  } finally {
    flow.dispose();
  }
}

class _ExportBody extends StatelessWidget {
  const _ExportBody({required this.flow, required this.sheet});

  final ExportFlow flow;
  final bool sheet;

  @override
  Widget build(BuildContext context) {
    final view = flow.view.value;
    final c = context.ec.colors;
    final content = switch (view) {
      ExportView.settings => _Settings(flow: flow, sheet: sheet),
      ExportView.progress => _Progress(flow: flow),
      ExportView.complete => _Complete(flow: flow),
      ExportView.error => _Notice(flow: flow, error: true),
      ExportView.cancelled => _Notice(flow: flow, error: false),
    };
    final header = _Heading(
      view: view,
      showClose: sheet && view != ExportView.progress,
    );
    if (sheet) {
      return DefaultTextStyle(
        style: EcType.base.copyWith(color: c.popoverForeground),
        child: Material(
          type: MaterialType.transparency,
          child: Padding(
            padding: EdgeInsets.only(
              bottom: MediaQuery.viewInsetsOf(context).bottom,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 8, 0),
                  child: header,
                ),
                Flexible(child: content),
              ],
            ),
          ),
        ),
      );
    }
    final width = switch (view) {
      ExportView.settings => 900.0,
      _ => 500.0,
    };
    return EcDialogPanel(
      maxWidth: width,
      showClose: view != ExportView.progress,
      children: [
        header,
        Flexible(child: content),
      ],
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading({required this.view, required this.showClose});

  final ExportView view;
  final bool showClose;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final (icon, title, description) = switch (view) {
      ExportView.settings => (
        null,
        'export.dialog.titleSettings',
        'export.dialog.descSettings',
      ),
      ExportView.progress => (
        Spinner(size: 20, color: c.primary),
        'export.dialog.titleProgress',
        'export.dialog.descProgress',
      ),
      ExportView.complete => (
        const Icon(
          LucideIcons.circleCheckBig,
          size: 20,
          color: TwColors.green500,
        ),
        'export.dialog.titleComplete',
        'export.dialog.descComplete',
      ),
      ExportView.error => (
        Icon(LucideIcons.circleAlert, size: 20, color: c.destructive),
        'export.dialog.titleError',
        'export.dialog.descError',
      ),
      ExportView.cancelled => (
        Icon(LucideIcons.x, size: 20, color: c.mutedForeground),
        'export.dialog.titleCancelled',
        'export.dialog.descCancelled',
      ),
    };
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 6,
            children: [
              Row(
                spacing: 8,
                children: [
                  ?icon,
                  Flexible(
                    child: Text(
                      context.t(title),
                      style: ecText(
                        18,
                        weight: 600,
                        height: 1,
                        tracking: EcTailwind.trackingTight,
                        color: c.foreground,
                      ),
                    ),
                  ),
                ],
              ),
              Text(
                context.t(description),
                style: EcType.sm.copyWith(color: c.mutedForeground),
              ),
            ],
          ),
        ),
        if (showClose)
          EcIconButton(
            icon: LucideIcons.x,
            label: context.t('common.close'),
            dimension: 40,
            onPressed: () => Navigator.of(context).maybePop(),
          ),
      ],
    );
  }
}

/// `Alert`: `rounded-lg border p-4` with an icon, or the destructive one.
class _Alert extends StatelessWidget {
  const _Alert({
    required this.icon,
    required this.text,
    this.destructive = false,
    this.tint,
    this.ink,
  });

  final IconData icon;
  final String text;
  final bool destructive;
  final Color? tint;
  final Color? ink;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final color = destructive ? c.destructive : (ink ?? c.foreground);
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: tint ?? c.background,
        borderRadius: BorderRadius.circular(ec.radii.lg),
        border: Border.all(
          color: destructive
              ? c.destructive.withValues(alpha: 0.5)
              : (tint == null ? c.border : TwColors.green900),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 12,
        children: [
          Icon(
            icon,
            size: 16,
            color: destructive ? c.destructive : (ink ?? c.foreground),
          ),
          Expanded(
            child: Text(text, style: EcType.sm.copyWith(color: color)),
          ),
        ],
      ),
    );
  }
}

/// `space-y-3 p-3 rounded-lg border bg-muted/20`.
class _Box extends StatelessWidget {
  const _Box({required this.children, this.spacing = 12});

  final List<Widget> children;
  final double spacing;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: c.muted.withValues(alpha: 0.2),
        borderRadius: BorderRadius.circular(ec.radii.lg),
        border: Border.all(color: c.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: spacing,
        children: children,
      ),
    );
  }
}

Widget _labelled(BuildContext context, String key, Widget control) => Column(
  crossAxisAlignment: CrossAxisAlignment.stretch,
  spacing: 8,
  children: [EcLabel(context.t(key)), control],
);

class _Settings extends StatelessWidget {
  const _Settings({required this.flow, required this.sheet});

  final ExportFlow flow;
  final bool sheet;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return SignalBuilder(
      builder: (context) {
        final state = flow.state.value;
        final info = flow.info.value;
        if (info == null) {
          return const Padding(
            padding: EdgeInsets.all(48),
            child: Center(child: Spinner(size: 24)),
          );
        }
        final video = state['mode'] != 'audio';
        final left = [
          if (((info['sequences'] as List?) ?? const []).length > 1)
            _sequencePicker(context, state, info),
          _modeToggle(context, state),
          _range(context, state, info),
          _preflight(context, info),
        ];
        final right = video
            ? _videoSettings(context, state, info)
            : _audioSettings(context, state, info);
        final features = context.services<EditorCustomization>().features.value;
        final footer = Container(
          padding: EdgeInsets.fromLTRB(
            sheet ? 16 : 0,
            16,
            sheet ? 16 : 0,
            sheet ? 16 + MediaQuery.paddingOf(context).bottom : 0,
          ),
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: c.border)),
          ),
          child: Wrap(
            alignment: WrapAlignment.end,
            spacing: 8,
            runSpacing: 8,
            children: [
              if (features.shows('export.bundle'))
                Builder(
                  builder: (anchor) => EcButton(
                    icon: LucideIcons.fileArchive,
                    label: anchor.t('toolbar.downloadProjectZip'),
                    variant: EcButtonVariant.ghost,
                    onPressed: features.enabled('export.bundle')
                        ? () => exportBundle(anchor)
                        : null,
                  ),
                ),
              if (!sheet)
                EcButton(
                  label: context.t('common.cancel'),
                  variant: EcButtonVariant.outline,
                  onPressed: () => Navigator.of(context).maybePop(),
                ),
              EcButton(
                label: video
                    ? context.t('export.settings.exportVideo')
                    : context.t('export.settings.exportAudio'),
                onPressed: info['actionsDisabled'] == true ? null : flow.start,
              ),
            ],
          ),
        );
        return LayoutBuilder(
          builder: (context, constraints) {
            final columns = constraints.maxWidth >= 700;
            final fields = columns
                ? Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 24,
                    children: [
                      SizedBox(
                        width: 320,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          spacing: 16,
                          children: left,
                        ),
                      ),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          spacing: 20,
                          children: right,
                        ),
                      ),
                    ],
                  )
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    spacing: 16,
                    children: [...left, ...right],
                  );
            return Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Flexible(
                  child: SingleChildScrollView(
                    padding: EdgeInsets.symmetric(
                      horizontal: sheet ? 16 : 0,
                      vertical: 16,
                    ),
                    child: fields,
                  ),
                ),
                footer,
              ],
            );
          },
        );
      },
    );
  }

  Widget _sequencePicker(BuildContext context, Json state, Json info) => Row(
    children: [
      Expanded(child: EcLabel(context.t('export.settings.sequence'))),
      SizedBox(
        width: 180,
        child: EcSelect<String>(
          value: state['sequenceId'] as String? ?? '',
          label: context.t('export.settings.sequence'),
          options: [
            for (final s in (info['sequences'] as List?) ?? const [])
              EcSelectOption(
                (s as Json)['id'] as String? ?? '',
                s['name'] as String? ?? '',
              ),
          ],
          onChanged: (value) =>
              flow.update({'sequenceId': value.isEmpty ? null : value}),
        ),
      ),
    ],
  );

  Widget _modeToggle(BuildContext context, Json state) {
    final ec = context.ec;
    final c = ec.colors;
    Widget option(String mode, IconData icon, String key) {
      final on = (state['mode'] ?? 'video') == mode;
      return EcPressable(
        onPressed: () => flow.update({'mode': mode}),
        toggled: on,
        borderRadius: BorderRadius.circular(EcRadii.rounded),
        semanticLabel: context.t(key),
        builder: (context, interaction) => SignalBuilder(
          builder: (context) => Container(
            padding: EdgeInsets.symmetric(
              horizontal: 12,
              vertical: context.density.isTouch ? 8 : 4,
            ),
            decoration: BoxDecoration(
              color: on ? c.background : null,
              borderRadius: BorderRadius.circular(EcRadii.rounded),
              boxShadow: on ? EcTailwind.shadowSm : null,
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              spacing: 6,
              children: [
                Icon(
                  icon,
                  size: 14,
                  color: on || interaction.hovered.value
                      ? c.foreground
                      : c.mutedForeground,
                ),
                Text(
                  context.t(key),
                  style: EcType.xs.copyWith(
                    fontWeight: FontWeight.w500,
                    fontVariations: const [FontVariation('wght', 500)],
                    color: on || interaction.hovered.value
                        ? c.foreground
                        : c.mutedForeground,
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }

    return Row(
      children: [
        Expanded(child: EcLabel(context.t('export.settings.exportType'))),
        Container(
          padding: const EdgeInsets.all(2),
          decoration: BoxDecoration(
            color: c.muted.withValues(alpha: 0.3),
            borderRadius: BorderRadius.circular(ec.radii.md),
            border: Border.all(color: c.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              option('video', LucideIcons.video, 'export.settings.video'),
              option('audio', LucideIcons.music, 'export.settings.audio'),
            ],
          ),
        ),
      ],
    );
  }

  Widget _range(BuildContext context, Json state, Json info) {
    final c = context.ec.colors;
    final range = (info['range'] as Json?) ?? const {};
    final fps = ((info['fps'] as num?) ?? 30).toDouble();
    final hasInOut = info['hasInOutPoints'] == true;
    final whole = state['renderWholeProject'] == true;
    Widget cell(String key, String value) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 2,
      children: [
        Text(
          context.t(key),
          style: EcType.xs.copyWith(color: c.mutedForeground),
        ),
        Text(value, style: ecText(14, mono: true, color: c.foreground)),
      ],
    );
    int frame(String key) => (range[key] as num?)?.round() ?? 0;
    return _Box(
      children: [
        Row(
          spacing: 8,
          children: [
            Icon(LucideIcons.scissors, size: 16, color: c.mutedForeground),
            Expanded(
              child: Text(
                context.t('export.settings.exportRange'),
                style: ecText(14, weight: 500),
              ),
            ),
            if (hasInOut) ...[
              Text(
                context.t('export.settings.renderWholeProject'),
                style: EcType.xs.copyWith(color: c.mutedForeground),
              ),
              EcSwitch(
                value: whole,
                semanticLabel: context.t('export.settings.renderWholeProject'),
                onChanged: (value) =>
                    flow.update({'renderWholeProject': value}),
              ),
            ],
          ],
        ),
        Row(
          children: [
            Expanded(
              child: cell(
                'export.settings.in',
                formatTimecode(frame('start'), fps),
              ),
            ),
            Expanded(
              child: cell(
                'export.settings.out',
                formatTimecode(frame('end'), fps),
              ),
            ),
            Expanded(
              child: cell(
                'export.settings.duration',
                formatRuntime(frame('duration') / fps),
              ),
            ),
          ],
        ),
        if (hasInOut && !whole)
          Text(
            context.t('export.settings.inOutRangeHint'),
            style: EcType.xs.copyWith(color: c.mutedForeground),
          ),
      ],
    );
  }

  Widget _preflight(BuildContext context, Json info) {
    final c = context.ec.colors;
    final preflight = info['preflight'] as Json?;
    if (preflight == null) {
      return _Box(
        children: [
          Text(
            context.t('export.preflight.checking'),
            style: EcType.xs.copyWith(color: c.mutedForeground),
          ),
        ],
      );
    }
    Color tone(String? severity) => switch (severity) {
      'error' => c.destructive,
      'warning' => TwColors.amber500,
      'info' => TwColors.blue500,
      _ => TwColors.green500,
    };
    final severity = preflight['severity'] as String?;
    return _Box(
      spacing: 8,
      children: [
        Row(
          spacing: 8,
          children: [
            Icon(
              severity == 'ok'
                  ? LucideIcons.circleCheckBig
                  : LucideIcons.circleAlert,
              size: 16,
              color: tone(severity),
            ),
            Expanded(
              child: Text(
                context.t('export.preflight.title'),
                style: ecText(14, weight: 500),
              ),
            ),
            Text(
              preflight['path'] as String? ?? '',
              style: EcType.xs.copyWith(color: c.mutedForeground),
            ),
          ],
        ),
        for (final check in (preflight['checks'] as List?) ?? const [])
          Text.rich(
            TextSpan(
              style: EcType.xs.copyWith(height: 1.625),
              children: [
                TextSpan(
                  text: (check as Json)['title'] as String? ?? '',
                  style: TextStyle(color: tone(check['severity'] as String?)),
                ),
                TextSpan(
                  text:
                      ' — ${check['detail'] ?? ''}'
                      '${check['fix'] == null ? '' : ' ${check['fix']}'}',
                  style: TextStyle(color: c.mutedForeground),
                ),
              ],
            ),
          ),
      ],
    );
  }

  List<Widget> _videoSettings(BuildContext context, Json state, Json info) {
    final c = context.ec.colors;
    final settings = (state['settings'] as Json?) ?? const {};
    final resolution = (settings['resolution'] as Json?) ?? const {};
    final width = (resolution['width'] as num?)?.round() ?? 0;
    final height = (resolution['height'] as num?)?.round() ?? 0;
    final presets = [
      for (final preset in (info['presets'] as List?) ?? const [])
        preset as Json,
    ];
    final rate = settings['rateControl'] as String? ?? 'auto';
    final resolved = ((info['resolvedVideoBitrate'] as num?) ?? 0).toDouble();
    final source = info['sourceVideo'] as Json?;
    final smart = (info['smartCopy'] as Json?) ?? const {};
    final subtitles = (info['subtitles'] as Json?) ?? const {};
    final subtitleOptions = [
      for (final option in (subtitles['options'] as List?) ?? const [])
        option as Json,
    ];
    final subtitleMode = subtitles['mode'] as String? ?? 'burn';
    final available = subtitles['available'] == true;
    final grid = LayoutBuilder(
      builder: (context, constraints) {
        final two = constraints.maxWidth >= 400;
        final fields = [
          _labelled(
            context,
            'export.settings.format',
            EcSelect<String>(
              value: state['container'] as String?,
              label: context.t('export.settings.format'),
              placeholder: context.t('export.settings.selectFormat'),
              options: [
                for (final o in (info['containerOptions'] as List?) ?? const [])
                  EcSelectOption(
                    (o as Json)['value'] as String,
                    o['label'] as String,
                    enabled: o['supported'] == true,
                  ),
              ],
              onChanged: (value) => flow.update({'container': value}),
            ),
          ),
          _labelled(
            context,
            'export.settings.codec',
            EcSelect<String>(
              value: settings['codec'] as String?,
              label: context.t('export.settings.codec'),
              placeholder: context.t('export.settings.selectCodec'),
              options: [
                for (final o in (info['codecOptions'] as List?) ?? const [])
                  EcSelectOption(
                    (o as Json)['value'] as String,
                    o['label'] as String,
                    enabled: o['supported'] == true,
                  ),
              ],
              onChanged: (value) => flow.updateSettings({'codec': value}),
            ),
          ),
          _labelled(
            context,
            'export.settings.quality',
            EcSelect<String>(
              value: settings['quality'] as String?,
              label: context.t('export.settings.quality'),
              placeholder: context.t('export.settings.selectQuality'),
              options: [
                for (final (value, key) in const [
                  ('low', 'export.settings.qualityLow'),
                  ('medium', 'export.settings.qualityMedium'),
                  ('high', 'export.settings.qualityHigh'),
                  ('ultra', 'export.settings.qualityUltra'),
                ])
                  EcSelectOption(value, context.t(key)),
              ],
              onChanged: (value) => flow.updateSettings({'quality': value}),
            ),
          ),
          _labelled(
            context,
            'export.settings.resolution',
            EcSelect<String>(
              value: '${width}x$height',
              label: context.t('export.settings.resolution'),
              placeholder: context.t('export.settings.selectResolution'),
              options: [
                for (final o
                    in (info['resolutionOptions'] as List?) ?? const [])
                  EcSelectOption(
                    (o as Json)['value'] as String,
                    o['label'] as String,
                  ),
              ],
              onChanged: (value) {
                final parts = value.split('x').map(int.tryParse).toList();
                flow.updateSettings({
                  'resolution': {
                    'width': parts.first ?? info['projectWidth'],
                    'height': parts.last ?? info['projectHeight'],
                  },
                });
              },
            ),
          ),
        ];
        return Wrap(
          spacing: 16,
          runSpacing: 16,
          children: [
            for (final field in fields)
              SizedBox(
                width: two
                    ? (constraints.maxWidth - 16) / 2
                    : constraints.maxWidth,
                child: field,
              ),
          ],
        );
      },
    );
    return [
      Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          Row(
            children: [
              Expanded(
                child: EcLabel(context.t('export.settings.presetLabel')),
              ),
              if (info['activePresetId'] == null)
                Text(
                  context.t('export.settings.presetCustom'),
                  style: EcType.xs.copyWith(color: c.mutedForeground),
                ),
            ],
          ),
          TileGrid(
            columns: 2,
            gap: 8,
            maxTileWidth: 400,
            children: [
              for (final preset in presets)
                _PresetButton(
                  label: preset['label'] as String? ?? '',
                  on: info['activePresetId'] == preset['id'],
                  onPressed: () => flow.update({
                    'container': preset['container'],
                    'settings': {
                      ...settings,
                      'codec': preset['codec'],
                      'quality': preset['quality'],
                      'rateControl': 'auto',
                      'videoBitrate': null,
                      'smartCopy': true,
                      'resolution': preset['resolution'],
                    },
                  }),
                ),
            ],
          ),
        ],
      ),
      if (info['supportError'] != null)
        _Alert(
          icon: LucideIcons.circleAlert,
          text: context.t('export.settings.codecSupportUnverified'),
        )
      else if (info['hasSupportedVideoPath'] == false)
        _Alert(
          icon: LucideIcons.circleAlert,
          text: context.t(
            'export.settings.cannotEncode',
            params: {'width': width, 'height': height},
          ),
        ),
      grid,
      _Box(
        children: [
          LayoutBuilder(
            builder: (context, constraints) {
              final two = constraints.maxWidth >= 400;
              final rateField = _labelled(
                context,
                'export.settings.rateControl',
                EcSelect<String>(
                  value: rate,
                  label: context.t('export.settings.rateControl'),
                  options: [
                    EcSelectOption(
                      'auto',
                      context.t('export.settings.rateControlAuto'),
                    ),
                    EcSelectOption(
                      'variable',
                      context.t('export.settings.rateControlVbr'),
                    ),
                    EcSelectOption(
                      'constant',
                      context.t('export.settings.rateControlCbr'),
                    ),
                  ],
                  onChanged: (value) => flow.updateSettings({
                    'rateControl': value,
                    'videoBitrate': value == 'auto'
                        ? null
                        : (settings['videoBitrate'] ?? resolved.round()),
                  }),
                ),
              );
              final bitrateField = Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 8,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: EcLabel(
                          context.t('export.settings.targetBitrate'),
                        ),
                      ),
                      if (source != null)
                        EcButton(
                          label: context.t('export.settings.useSourceBitrate'),
                          variant: EcButtonVariant.ghost,
                          size: EcButtonSize.sm,
                          onPressed: () => flow.updateSettings({
                            'rateControl': 'variable',
                            'videoBitrate': source['bitrate'],
                          }),
                        ),
                    ],
                  ),
                  EcNumberField(
                    value:
                        (((settings['videoBitrate'] as num?) ?? resolved) /
                        1000000),
                    unit: 'Mbps',
                    unitWidth: 40,
                    min: 0.1,
                    max: 500,
                    step: 0.1,
                    enabled: rate != 'auto',
                    format: (value) => value.toStringAsFixed(2),
                    onChanged: (mbps) => flow.updateSettings({
                      'videoBitrate': (mbps * 1000000).round(),
                    }),
                  ),
                ],
              );
              return Wrap(
                spacing: 12,
                runSpacing: 12,
                children: [
                  for (final field in [rateField, bitrateField])
                    SizedBox(
                      width: two
                          ? (constraints.maxWidth - 12) / 2
                          : constraints.maxWidth,
                      child: field,
                    ),
                ],
              );
            },
          ),
          Container(
            padding: const EdgeInsets.only(top: 12),
            decoration: BoxDecoration(
              border: Border(top: BorderSide(color: c.border)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 16,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    spacing: 4,
                    children: [
                      Text(
                        context.t('export.settings.smartCopy'),
                        style: ecText(14, weight: 500),
                      ),
                      Text(
                        smart['status'] as String? ?? '',
                        style: EcType.xs.copyWith(color: c.mutedForeground),
                      ),
                    ],
                  ),
                ),
                EcSwitch(
                  value: settings['smartCopy'] != false,
                  semanticLabel: context.t('export.settings.smartCopy'),
                  onChanged: (value) =>
                      flow.updateSettings({'smartCopy': value}),
                ),
              ],
            ),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: c.background.withValues(alpha: 0.6),
              borderRadius: BorderRadius.circular(context.ec.radii.md),
            ),
            child: Wrap(
              spacing: 16,
              runSpacing: 4,
              children: [
                Text(
                  smart['willRun'] == true
                      ? context.t('export.settings.smartCopyPath')
                      : '${(resolved / 1000000).toStringAsFixed(2)} Mbps '
                            '${rate == 'constant' ? 'CBR' : 'VBR'}',
                  style: EcType.xs.copyWith(
                    color: c.foreground,
                    fontWeight: FontWeight.w500,
                    fontVariations: const [FontVariation('wght', 500)],
                  ),
                ),
                Text(
                  context.t(
                    'export.settings.estimatedSize',
                    params: {
                      'size': formatBytes(
                        (info['estimatedFileSizeBytes'] as num?) ?? 0,
                      ),
                    },
                  ),
                  style: EcType.xs.copyWith(color: c.mutedForeground),
                ),
                if (source != null)
                  Text(
                    context.t(
                      'export.settings.sourceBitrate',
                      params: {
                        'bitrate':
                            (((source['bitrate'] as num?) ?? 0) / 1000000)
                                .toStringAsFixed(2),
                      },
                    ),
                    style: EcType.xs.copyWith(color: c.mutedForeground),
                  ),
              ],
            ),
          ),
        ],
      ),
      _Box(
        spacing: 8,
        children: [
          Row(
            spacing: 12,
            children: [
              Expanded(
                child: Text(
                  context.t('export.settings.subtitles'),
                  style: ecText(14, weight: 500),
                ),
              ),
              SizedBox(
                width: 160,
                child: EcSelect<String>(
                  value: subtitleMode,
                  label: context.t('export.settings.subtitles'),
                  options: [
                    for (final option in subtitleOptions)
                      EcSelectOption(
                        option['value'] as String,
                        option['label'] as String,
                      ),
                  ],
                  onChanged: available
                      ? (value) => flow.update({'subtitleMode': value})
                      : null,
                ),
              ),
            ],
          ),
          Text(
            available
                ? subtitleOptions
                          .where((option) => option['value'] == subtitleMode)
                          .map((option) => option['description'] as String?)
                          .firstOrNull ??
                      ''
                : context.t('export.settings.noTranscriptSegments'),
            style: EcType.xs.copyWith(color: c.mutedForeground),
          ),
        ],
      ),
    ];
  }

  List<Widget> _audioSettings(BuildContext context, Json state, Json info) {
    final settings = (state['settings'] as Json?) ?? const {};
    return [
      _Alert(
        icon: LucideIcons.music,
        text: context.t('export.settings.audioOnlyNote'),
      ),
      _labelled(
        context,
        'export.settings.format',
        EcSelect<String>(
          value: state['audioContainer'] as String?,
          label: context.t('export.settings.format'),
          placeholder: context.t('export.settings.selectFormat'),
          options: [
            for (final o in (info['audioContainers'] as List?) ?? const [])
              EcSelectOption(
                (o as Json)['value'] as String,
                '${o['label']}  ${o['description']}',
              ),
          ],
          onChanged: (value) => flow.update({'audioContainer': value}),
        ),
      ),
      _labelled(
        context,
        'export.settings.quality',
        EcSelect<String>(
          value: settings['quality'] as String?,
          label: context.t('export.settings.quality'),
          placeholder: context.t('export.settings.selectQuality'),
          options: [
            for (final (value, key) in const [
              ('low', 'export.settings.audioQualityLow'),
              ('medium', 'export.settings.audioQualityMedium'),
              ('high', 'export.settings.audioQualityHigh'),
              ('ultra', 'export.settings.audioQualityUltra'),
            ])
              EcSelectOption(value, context.t(key)),
          ],
          onChanged: (value) => flow.updateSettings({'quality': value}),
        ),
      ),
    ];
  }
}

/// `rounded-md border px-3 py-2 text-left text-sm font-medium`, primary
/// when the settings match it.
class _PresetButton extends StatelessWidget {
  const _PresetButton({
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
            padding: EdgeInsets.symmetric(
              horizontal: 12,
              vertical: context.density.isTouch ? 12 : 8,
            ),
            decoration: BoxDecoration(
              color: on
                  ? c.primary.withValues(alpha: 0.1)
                  : c.muted.withValues(alpha: 0.2),
              borderRadius: BorderRadius.circular(ec.radii.md),
              border: Border.all(
                color: on
                    ? c.primary
                    : hot
                    ? c.primary.withValues(alpha: 0.5)
                    : c.border,
              ),
            ),
            child: Text(
              label,
              style: ecText(
                14,
                weight: 500,
                color: on || hot ? c.foreground : c.mutedForeground,
              ),
            ),
          );
        },
      ),
    );
  }
}

class _Progress extends StatelessWidget {
  const _Progress({required this.flow});

  final ExportFlow flow;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    return SignalBuilder(
      builder: (context) {
        final progress = flow.progress.value;
        final percent = ((progress?['progress'] as num?) ?? 0).toDouble();
        final phase = progress?['phase'] as String? ?? 'preparing';
        final label = switch (phase) {
          'rendering' => context.t('export.progress.rendering'),
          'encoding' => context.t('export.progress.encoding'),
          'finalizing' => context.t('export.progress.finalizing'),
          _ =>
            progress?['message'] as String? ??
                context.t('export.progress.preparing'),
        };
        final current = (progress?['currentFrame'] as num?)?.round();
        final total = (progress?['totalFrames'] as num?)?.round();
        final elapsed = flow.elapsed.value;
        Widget stat(IconData icon, String key, String value) => Row(
          mainAxisSize: MainAxisSize.min,
          spacing: 8,
          children: [
            Icon(icon, size: 16, color: c.mutedForeground),
            Text(
              context.t(key),
              style: EcType.sm.copyWith(color: c.mutedForeground),
            ),
            Text(
              value,
              style: ecText(14, weight: 500, features: EcType.tabular),
            ),
          ],
        );
        return Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 16,
            children: [
              EcProgress(value: percent, height: 8),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: EcType.sm.copyWith(color: c.mutedForeground),
                    ),
                  ),
                  Text(
                    '${percent.round()}%',
                    style: ecText(14, weight: 500, features: EcType.tabular),
                  ),
                ],
              ),
              Wrap(
                spacing: 24,
                runSpacing: 8,
                children: [
                  if (current != null && total != null)
                    stat(
                      LucideIcons.film,
                      'export.progress.framesLabel',
                      '$current/$total',
                    ),
                  if (elapsed > 0)
                    stat(
                      LucideIcons.clock,
                      'export.progress.elapsedLabel',
                      formatRuntime(elapsed),
                    ),
                ],
              ),
              Text(
                tx(
                  context,
                  'export.progress.keepAppOpen',
                  'Keep the editor open until the export finishes.',
                ),
                style: EcType.xs.copyWith(color: c.mutedForeground),
              ),
              Align(
                alignment: Alignment.centerRight,
                child: EcButton(
                  label: context.t('export.progress.cancelExport'),
                  variant: EcButtonVariant.outline,
                  onPressed: flow.cancel,
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _Complete extends StatelessWidget {
  const _Complete({required this.flow});

  final ExportFlow flow;

  @override
  Widget build(BuildContext context) {
    final customization = context.services<EditorCustomization>();
    return SignalBuilder(
      builder: (context) {
        final result = flow.result.value;
        final deliver = customization.actions.value.deliver;
        final audio = flow.state.value['mode'] == 'audio';
        final size = result?.file.existsSync() == true
            ? result!.file.lengthSync()
            : null;
        final light = context.ec.brightness == Brightness.light;
        return Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 16,
            children: [
              _Alert(
                icon: LucideIcons.circleCheckBig,
                tint: light
                    ? TwColors.green500.withValues(alpha: 0.1)
                    : TwColors.green950,
                ink: light ? TwColors.green600 : TwColors.green400,
                text: audio
                    ? context.t('export.complete.audioSuccess')
                    : context.t('export.complete.videoSuccess'),
              ),
              Wrap(
                spacing: 24,
                runSpacing: 8,
                children: [
                  if (size != null)
                    _stat(
                      context,
                      LucideIcons.hardDrive,
                      'export.complete.fileSizeLabel',
                      formatBytes(size),
                    ),
                  if (flow.elapsed.value > 0)
                    _stat(
                      context,
                      LucideIcons.clock,
                      'export.complete.timeTakenLabel',
                      formatRuntime(flow.elapsed.value),
                    ),
                ],
              ),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                spacing: 8,
                children: [
                  EcButton(
                    label: context.t('common.close'),
                    variant: EcButtonVariant.outline,
                    onPressed: () => Navigator.of(context).maybePop(),
                  ),
                  Builder(
                    builder: (anchor) => EcButton(
                      icon: deliver != null
                          ? deliver.icon
                          : (Platform.isAndroid || Platform.isIOS)
                          ? LucideIcons.share2
                          : LucideIcons.download,
                      label:
                          deliver?.label ??
                          ((Platform.isAndroid || Platform.isIOS)
                              ? tx(anchor, 'export.complete.share', 'Share')
                              : anchor.t('export.complete.download')),
                      onPressed: flow.delivering.value || result == null
                          ? null
                          : () {
                              final box =
                                  anchor.findRenderObject() as RenderBox?;
                              flow.deliver(
                                deliver,
                                box == null
                                    ? null
                                    : box.localToGlobal(Offset.zero) & box.size,
                              );
                            },
                    ),
                  ),
                ],
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _stat(BuildContext context, IconData icon, String key, String value) {
    final c = context.ec.colors;
    return Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 8,
      children: [
        Icon(icon, size: 16, color: c.mutedForeground),
        Text(
          context.t(key),
          style: EcType.sm.copyWith(color: c.mutedForeground),
        ),
        Text(value, style: ecText(14, weight: 500)),
      ],
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.flow, required this.error});

  final ExportFlow flow;
  final bool error;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.all(16),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 16,
      children: [
        _Alert(
          icon: error ? LucideIcons.circleAlert : LucideIcons.x,
          destructive: error,
          text: error
              ? flow.error.value ?? ''
              : context.t('export.cancelled.message'),
        ),
        Align(
          alignment: Alignment.centerRight,
          child: EcButton(
            label: context.t('common.close'),
            variant: EcButtonVariant.outline,
            onPressed: () => Navigator.of(context).maybePop(),
          ),
        ),
      ],
    ),
  );
}
