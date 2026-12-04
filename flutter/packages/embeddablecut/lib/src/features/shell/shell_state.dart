// SPDX-License-Identifier: MIT

import 'package:signals/signals.dart';

import '../library/library_panel.dart';

/// What a phone's bottom bar opens in the dock above it: a library tab, or
/// the inspector for what's selected.
sealed class DockTool {
  const DockTool();
}

class LibraryDock extends DockTool {
  const LibraryDock(this.tab);
  final LibraryTab tab;

  @override
  bool operator ==(Object other) => other is LibraryDock && other.tab == tab;

  @override
  int get hashCode => tab.hashCode;
}

class InspectorDock extends DockTool {
  const InspectorDock();

  @override
  bool operator ==(Object other) => other is InspectorDock;

  @override
  int get hashCode => 0;
}

/// The shell's own state, kept across layouts: unfolding a phone keeps the
/// library tab and what was open.
class ShellState {
  /// The wide layout's left sidebar tab.
  final libraryTab = signal(LibraryTab.media);

  /// Whether the wide layout's sidebars show (`[` and `]`, as on the web).
  final leftOpen = signal(true);
  final rightOpen = signal(true);

  /// The phone's open dock, if any.
  final dock = signal<DockTool?>(null);

  /// The timeline's share of the height below the top bar, 0..1, dragged
  /// on the divider.
  final timelineFraction = signal(0.42);

  void toggleDock(DockTool tool) =>
      dock.value = dock.value == tool ? null : tool;
}
