// SPDX-License-Identifier: MIT

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:get_it/get_it.dart';

import '../../editor_scope.dart';
import '../../engine/engine_host.dart';
import '../../host/customization.dart';
import '../../i18n/strings.dart';
import '../../layout/window.dart';
import '../../theme/ec_theme.dart';
import '../../widgets/ec_toast.dart';
import 'timeline_header.dart';
import 'timeline_hotkeys.dart';
import 'timeline_services.dart';
import 'timeline_style.dart';
import 'timeline_surface.dart';
import 'timeline_track_headers.dart';

export 'timeline_services.dart' show TimelineServices;

/// The timeline: ruler, tracks, clips, playhead, and the tools above them.
/// Fills what it's given; the shell decides its height.
class TimelinePanel extends StatelessWidget {
  const TimelinePanel({super.key});

  @override
  Widget build(BuildContext context) {
    final timeline = context.services<TimelineServices>();
    final c = context.ec.colors;
    final sidebar = context.windowClass.isCompact
        ? TimelineMetrics.compactSidebarWidth
        : TimelineMetrics.sidebarWidth;
    // `timeline-bg h-full border-t border-border`: the class resolves to no
    // color on the web (`oklch(var(--timeline-bg))` is invalid), so the
    // editor's background shows through, as here.
    return TimelineShortcuts(
      timeline: timeline,
      child: Semantics(
        container: true,
        label: context.t('timeline.region'),
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: c.background,
            border: Border(top: BorderSide(color: c.border)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TimelineHeader(timeline: timeline),
              Expanded(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    SizedBox(
                      width: sidebar,
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          border: Border(right: BorderSide(color: c.border)),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            TimelineSidebarTop(timeline: timeline),
                            Expanded(
                              child: ClipRect(
                                child: TimelineTrackHeaders(timeline: timeline),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    Expanded(
                      child: ClipRect(
                        child: TimelineSurface(timeline: timeline),
                      ),
                    ),
                  ],
                ),
              ),
              Row(
                children: [
                  Container(
                    width: sidebar,
                    height: TimelineMetrics.navigatorHeight,
                    decoration: BoxDecoration(
                      border: Border(
                        right: BorderSide(color: c.border),
                        top: BorderSide(color: c.border),
                      ),
                    ),
                  ),
                  Expanded(child: TimelineNavigator(timeline: timeline)),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The web's timeline shortcuts while this editor has the keyboard and no
/// text field does (`HOTKEY_OPTIONS`: never in form fields).
class TimelineShortcuts extends StatefulWidget {
  const TimelineShortcuts({
    super.key,
    required this.timeline,
    required this.child,
  });

  final TimelineServices timeline;
  final Widget child;

  @override
  State<TimelineShortcuts> createState() => _TimelineShortcutsState();
}

class _TimelineShortcutsState extends State<TimelineShortcuts> {
  @override
  void initState() {
    super.initState();
    HardwareKeyboard.instance.addHandler(_onKey);
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_onKey);
    super.dispose();
  }

  bool _ours() {
    final focus = FocusManager.instance.primaryFocus?.context;
    if (focus == null) return true;
    if (focus.widget is EditableText ||
        focus.findAncestorWidgetOfExactType<EditableText>() != null) {
      return false;
    }
    // Focus in another editor, or elsewhere in the host's app, isn't ours;
    // the root scope (nothing focused) is.
    final scope = focus.getInheritedWidgetOfExactType<EditorScope>();
    if (scope == null) {
      return FocusManager.instance.primaryFocus ==
          FocusManager.instance.rootScope;
    }
    return identical(scope.controller, context.editor);
  }

  bool _onKey(KeyEvent event) {
    if (event is KeyUpEvent || !mounted || !_ours()) return false;
    final binding = bindingOf(event, HardwareKeyboard.instance);
    if (binding == null) return false;
    return widget.timeline.handleBinding(
      binding,
      repeat: event is KeyRepeatEvent,
    );
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

/// Registers the timeline's services in an editor's container.
void registerTimeline(GetIt services) {
  services.registerLazySingleton<TimelineServices>(
    () => TimelineServices(
      host: services<EngineHost>(),
      customization: services<EditorCustomization>(),
      strings: services.isRegistered<EditorStrings>()
          ? services<EditorStrings>()
          : null,
      toaster: services.isRegistered<EcToaster>()
          ? services<EcToaster>()
          : null,
    ),
    dispose: (timeline) => timeline.dispose(),
  );
}
