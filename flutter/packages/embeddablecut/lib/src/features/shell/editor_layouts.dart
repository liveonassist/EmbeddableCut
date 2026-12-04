// SPDX-License-Identifier: MIT
//
// The editor's layouts, one per room: a phone, a half-open foldable, a
// tablet or unfolded phone, a desktop window. Each places the same panels;
// only where they sit changes. Decided from the window, never the device.

import '../../i18n/strings.dart';

import 'dart:math' as math;

import 'package:flutter/widgets.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../../editor_scope.dart';
import '../../host/customization.dart';
import '../../layout/window.dart';
import '../../theme/ec_theme.dart';
import '../../theme/lucide.g.dart';
import '../../theme/type.dart';
import '../../widgets/ec_button.dart';
import '../inspector/inspector_panel.dart';
import '../library/library_panel.dart';
import '../timeline/timeline_panel.dart';
import 'preview_pane.dart';
import 'shell_state.dart';
import 'top_bar.dart';

class EditorLayout extends StatelessWidget {
  const EditorLayout({super.key});

  @override
  Widget build(BuildContext context) {
    final fold = context.fold;
    final window = context.windowClass;
    final Widget body;
    if (fold?.posture == FoldPosture.tabletop) {
      body = _TabletopLayout(fold: fold!);
    } else if (window.isCompact) {
      body = const _CompactLayout();
    } else if (window != WindowClass.large ||
        fold?.posture == FoldPosture.book) {
      // The web's three columns need a desktop's width: below it, an
      // unfolded phone or a tablet gets the preview and one side panel.
      body = const _MediumLayout();
    } else {
      body = const _ExpandedLayout();
    }
    return ColoredBox(
      color: context.ec.colors.background,
      child: Column(
        children: [
          const EditorTopBar(),
          Expanded(child: body),
        ],
      ),
    );
  }
}

/// A slot a host may have replaced (`ReplaceableSlot`).
Widget _slot(BuildContext context, ReplaceableSlot slot, Widget builtIn) =>
    SignalBuilder(
      builder: (context) {
        final replacement = context
            .services<EditorCustomization>()
            .contributions
            .value
            .components[slot];
        return replacement == null ? builtIn : replacement(context);
      },
    );

Widget _preview(BuildContext context, {bool transport = true}) => _slot(
  context,
  ReplaceableSlot.preview,
  PreviewPane(showTransport: transport),
);

Widget _timeline(BuildContext context) =>
    _slot(context, ReplaceableSlot.timeline, const TimelinePanel());

Widget _inspector(BuildContext context) =>
    _slot(context, ReplaceableSlot.propertiesSidebar, const InspectorPanel());

/// Preview over a resizable timeline, with the dock and tool bar of a phone.
class _CompactLayout extends StatelessWidget {
  const _CompactLayout();

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Expanded(
        child: _Split(top: _preview(context), bottom: const _DockOrTimeline()),
      ),
      const ToolBar(),
    ],
  );
}

/// The phone's dock when a tool is open, the timeline otherwise. The preview
/// stays live above either.
class _DockOrTimeline extends StatelessWidget {
  const _DockOrTimeline();

  @override
  Widget build(BuildContext context) {
    final shell = context.services<ShellState>();
    final colors = context.ec.colors;
    return SignalBuilder(
      builder: (context) {
        final dock = shell.dock.value;
        if (dock == null) return _timeline(context);
        final (title, child) = switch (dock) {
          LibraryDock(:final tab) => (
            context.t(tab.labelKey),
            LibraryPanel(tab: tab),
          ),
          InspectorDock() => (
            context.t('editor.propertiesSidebar.title'),
            _inspector(context),
          ),
        };
        return ColoredBox(
          color: colors.panelBg,
          child: Column(
            children: [
              _PanelHeader(
                title: title,
                trailing: EcIconButton(
                  icon: LucideIcons.chevronDown,
                  label: context.t('common.close'),
                  dimension: 44,
                  onPressed: () => shell.dock.value = null,
                ),
              ),
              Expanded(child: child),
            ],
          ),
        );
      },
    );
  }
}

/// Preview beside a side panel, timeline below: a small tablet, or a phone
/// held open like a book, where the panes meet at the hinge.
class _MediumLayout extends StatelessWidget {
  const _MediumLayout();

  @override
  Widget build(BuildContext context) => _Split(
    top: AdaptivePanes(
      minWidth: 0,
      primaryFraction: 0.6,
      primary: _preview(context),
      secondary: const _SidePanel(),
    ),
    bottom: _timeline(context),
  );
}

/// The web's layout: library, preview and inspector side by side, the
/// timeline under them.
class _ExpandedLayout extends StatelessWidget {
  const _ExpandedLayout();

  @override
  Widget build(BuildContext context) {
    final shell = context.services<ShellState>();
    final colors = context.ec.colors;
    final features = context.services<EditorCustomization>().features;
    return _Split(
      top: SignalBuilder(
        builder: (context) => Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (features.value.shows('sidebar')) ...[
              const _LibraryRail(),
              if (shell.leftOpen.value)
                SizedBox(
                  width: 300,
                  child: _Bordered(
                    right: true,
                    child: _slot(
                      context,
                      ReplaceableSlot.mediaSidebar,
                      LibraryPanel(tab: shell.libraryTab.value),
                    ),
                  ),
                ),
            ],
            Expanded(child: _preview(context)),
            if (features.value.shows('inspector') && shell.rightOpen.value)
              SizedBox(
                width: 320,
                child: _Bordered(
                  left: true,
                  child: ColoredBox(
                    color: colors.panelBg,
                    child: _inspector(context),
                  ),
                ),
              ),
          ],
        ),
      ),
      bottom: _timeline(context),
    );
  }
}

/// Half open with the hinge across: the picture above it, everything you
/// touch below, where the device rests.
class _TabletopLayout extends StatelessWidget {
  const _TabletopLayout({required this.fold});

  final Fold fold;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      // The fold is in window coordinates; the top bar sits above us.
      final box = context.findRenderObject() as RenderBox?;
      final top = box?.hasSize == true ? box!.localToGlobal(Offset.zero).dy : 0;
      final above = (fold.bounds.top - top).clamp(0.0, constraints.maxHeight);
      return Column(
        children: [
          SizedBox(height: above, child: _preview(context)),
          SizedBox(height: fold.bounds.height),
          const Expanded(child: _DockOrTimeline()),
          const ToolBar(),
        ],
      );
    },
  );
}

/// The medium layout's right pane: the inspector while something is
/// selected, the library otherwise.
class _SidePanel extends StatelessWidget {
  const _SidePanel();

  @override
  Widget build(BuildContext context) {
    final engine = context.engine;
    final shell = context.services<ShellState>();
    final colors = context.ec.colors;
    return _Bordered(
      left: true,
      child: ColoredBox(
        color: colors.panelBg,
        child: SignalBuilder(
          builder: (context) {
            if (engine.selectedItemIds.value.isNotEmpty) {
              return _inspector(context);
            }
            return Column(
              children: [
                _LibraryTabs(
                  selected: shell.libraryTab.value,
                  onSelect: (tab) => shell.libraryTab.value = tab,
                ),
                Expanded(child: LibraryPanel(tab: shell.libraryTab.value)),
              ],
            );
          },
        ),
      ),
    );
  }
}

/// Two regions, top and bottom, with a divider that resizes them.
class _Split extends StatelessWidget {
  const _Split({required this.top, required this.bottom});

  final Widget top;
  final Widget bottom;

  @override
  Widget build(BuildContext context) {
    final shell = context.services<ShellState>();
    final colors = context.ec.colors;
    final touch = context.density.isTouch;
    return LayoutBuilder(
      builder: (context, constraints) => SignalBuilder(
        builder: (context) {
          final height = constraints.maxHeight;
          // Neither side below its minimum while there's room for both;
          // when there isn't, they share what there is.
          final floor = math.min(120.0, height * 0.4);
          final ceiling = math.max(
            floor,
            height - math.min(160.0, height * 0.6),
          );
          final bottomHeight = (height * shell.timelineFraction.value).clamp(
            floor,
            ceiling,
          );
          return Column(
            children: [
              Expanded(child: top),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onVerticalDragUpdate: (details) {
                  final next = (bottomHeight - details.delta.dy) / height;
                  shell.timelineFraction.value = next.clamp(0.15, 0.8);
                },
                child: MouseRegion(
                  cursor: SystemMouseCursors.resizeRow,
                  child: SizedBox(
                    // The divider draws a pixel and grabs a finger's width.
                    height: touch ? 12 : 5,
                    child: Center(
                      child: Container(height: 1, color: colors.border),
                    ),
                  ),
                ),
              ),
              SizedBox(height: bottomHeight, child: bottom),
            ],
          );
        },
      ),
    );
  }
}

/// The wide layout's icon rail: the library's tabs, and the host's panels.
class _LibraryRail extends StatelessWidget {
  const _LibraryRail();

  @override
  Widget build(BuildContext context) {
    final shell = context.services<ShellState>();
    final features = context.services<EditorCustomization>().features;
    final colors = context.ec.colors;
    return Container(
      width: 48,
      decoration: BoxDecoration(
        color: colors.panelHeader,
        border: Border(right: BorderSide(color: colors.border)),
      ),
      child: SignalBuilder(
        builder: (context) => Column(
          children: [
            const SizedBox(height: 6),
            for (final tab in LibraryTab.values)
              if (features.value.shows(tab.feature))
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2),
                  child: EcIconButton(
                    icon: tab.icon,
                    label: context.t(tab.labelKey),
                    active:
                        shell.leftOpen.value && shell.libraryTab.value == tab,
                    onPressed: features.value.enabled(tab.feature)
                        ? () {
                            if (shell.libraryTab.value == tab) {
                              shell.leftOpen.value = !shell.leftOpen.value;
                            } else {
                              shell
                                ..libraryTab.value = tab
                                ..leftOpen.value = true;
                            }
                          }
                        : null,
                  ),
                ),
          ],
        ),
      ),
    );
  }
}

/// The library's tabs as a scrolling strip, for a pane too narrow for a rail.
class _LibraryTabs extends StatelessWidget {
  const _LibraryTabs({required this.selected, required this.onSelect});

  final LibraryTab selected;
  final ValueChanged<LibraryTab> onSelect;

  @override
  Widget build(BuildContext context) {
    final features = context.services<EditorCustomization>().features.value;
    final colors = context.ec.colors;
    return Container(
      decoration: BoxDecoration(
        color: colors.panelHeader,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      height: context.density.isTouch ? 48 : 40,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 4),
        children: [
          for (final tab in LibraryTab.values)
            if (features.shows(tab.feature))
              EcIconButton(
                icon: tab.icon,
                label: context.t(tab.labelKey),
                active: tab == selected,
                dimension: context.density.isTouch ? 44 : 32,
                onPressed: features.enabled(tab.feature)
                    ? () => onSelect(tab)
                    : null,
              ),
        ],
      ),
    );
  }
}

/// A phone's tools: the library's tabs, and the inspector once something is
/// selected. Each opens its panel in the dock above.
class ToolBar extends StatelessWidget {
  const ToolBar({super.key});

  @override
  Widget build(BuildContext context) {
    final shell = context.services<ShellState>();
    final engine = context.engine;
    final features = context.services<EditorCustomization>().features;
    final colors = context.ec.colors;
    final bottom = MediaQuery.paddingOf(context).bottom;
    return Container(
      decoration: BoxDecoration(
        color: colors.panelHeader,
        border: Border(top: BorderSide(color: colors.border)),
      ),
      padding: EdgeInsets.only(bottom: bottom),
      height: 60 + bottom,
      child: SignalBuilder(
        builder: (context) {
          final dock = shell.dock.value;
          Widget tool(DockTool target, IconData icon, String label, bool on) =>
              _ToolButton(
                icon: icon,
                label: label,
                active: dock == target,
                onPressed: on ? () => shell.toggleDock(target) : null,
              );
          return ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 4),
            children: [
              if (engine.selectedItemIds.value.isNotEmpty &&
                  features.value.shows('inspector'))
                tool(
                  const InspectorDock(),
                  LucideIcons.slidersHorizontal,
                  context.t('toolbar.workspaces.edit'),
                  features.value.enabled('inspector'),
                ),
              if (features.value.shows('sidebar'))
                for (final tab in LibraryTab.values)
                  if (features.value.shows(tab.feature))
                    tool(
                      LibraryDock(tab),
                      tab.icon,
                      context.t(tab.labelKey),
                      features.value.enabled(tab.feature),
                    ),
            ],
          );
        },
      ),
    );
  }
}

class _ToolButton extends StatelessWidget {
  const _ToolButton({
    required this.icon,
    required this.label,
    required this.active,
    required this.onPressed,
  });

  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final colors = context.ec.colors;
    final color = onPressed == null
        ? colors.mutedForeground.withValues(alpha: 0.5)
        : active
        ? colors.primary
        : colors.foreground;
    return Semantics(
      button: true,
      selected: active,
      label: label,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onPressed,
        child: SizedBox(
          width: 64,
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 20, color: color),
              const SizedBox(height: 4),
              Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: EcType.micro.copyWith(color: color),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PanelHeader extends StatelessWidget {
  const _PanelHeader({required this.title, this.trailing});

  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final colors = context.ec.colors;
    return Container(
      height: 44,
      padding: const EdgeInsets.only(left: 12),
      decoration: BoxDecoration(
        color: colors.panelHeader,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              style: EcType.label.copyWith(color: colors.foreground),
            ),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

class _Bordered extends StatelessWidget {
  const _Bordered({required this.child, this.left = false, this.right = false});

  final Widget child;
  final bool left;
  final bool right;

  @override
  Widget build(BuildContext context) {
    final side = BorderSide(color: context.ec.colors.border);
    return DecoratedBox(
      position: DecorationPosition.foreground,
      decoration: BoxDecoration(
        border: Border(
          left: left ? side : BorderSide.none,
          right: right ? side : BorderSide.none,
        ),
      ),
      child: child,
    );
  }
}
