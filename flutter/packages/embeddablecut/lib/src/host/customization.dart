// SPDX-License-Identifier: MIT
//
// What a host changes about the editor, by the same names as the web
// editor's: features to hide or lock (`FEATURE_IDS`), actions to take over
// (`EditorActions`), and contributions (`UiContributions`). One host can
// configure both editors from one list.

import 'package:signals/signals.dart';

import 'package:flutter/widgets.dart';

import '../controller.dart';
import '../models/project.dart';
import '../models/timeline.dart';

/// How a feature shows: as usual, not at all, or visible but disabled.
enum FeatureMode { on, hidden, locked }

/// What a feature applies to, when a host's rule asks.
class FeatureContext {
  const FeatureContext({required this.id, this.items = const [], this.track});

  final String id;
  final List<TimelineItem> items;
  final Track? track;
}

/// A feature's setting: [FeatureMode], or a rule deciding per target.
typedef FeatureRule = FeatureMode Function(FeatureContext context);

/// The built-in features a host hides or locks, by the web's ids. Ids are
/// dotted: `toolbar` covers every `toolbar.*`, and the most restrictive of a
/// feature and its parents applies.
@immutable
class EditorFeatures {
  const EditorFeatures([this._settings = const {}]);

  /// Each value a [FeatureMode] or a [FeatureRule].
  final Map<String, Object> _settings;

  static const _rank = {
    FeatureMode.on: 0,
    FeatureMode.locked: 1,
    FeatureMode.hidden: 2,
  };

  FeatureMode mode(
    String id, {
    List<TimelineItem> items = const [],
    Track? track,
  }) {
    var mode = FeatureMode.on;
    final parts = id.split('.');
    for (var i = 1; i <= parts.length; i++) {
      final setting = _settings[parts.take(i).join('.')];
      final next = switch (setting) {
        FeatureMode() => setting,
        FeatureRule() => setting(
          FeatureContext(id: id, items: items, track: track),
        ),
        _ => null,
      };
      if (next != null && _rank[next]! > _rank[mode]!) mode = next;
      if (mode == FeatureMode.hidden) return mode;
    }
    return mode;
  }

  bool shows(String id) => mode(id) != FeatureMode.hidden;
  bool enabled(String id) => mode(id) == FeatureMode.on;
}

/// Why a save was asked for (`SaveTrigger`).
enum SaveTrigger { user, auto, leave, export }

/// An action the host takes over, optionally renamed.
class HostAction<T> {
  const HostAction(this.run, {this.label, this.icon});

  final Future<void> Function(EditorController controller, T context) run;
  final String? label;
  final IconData? icon;
}

/// The editor's actions a host takes over (`EditorActions`); the editor's
/// own behavior runs for any left out.
@immutable
class EditorActions {
  const EditorActions({
    this.save,
    this.saveAs,
    this.exportVideo,
    this.exportBundle,
    this.deliver,
    this.help,
    this.close,
  });

  /// Saving: the host stores `controller.toDocument()` and calls
  /// `controller.markSaved()`. Without it the editor has nowhere to save,
  /// so Save doesn't show.
  final HostAction<SaveTrigger>? save;

  /// Offered beside Save only when given.
  final HostAction<void>? saveAs;

  /// Opening the host's own export flow instead of the editor's sheet.
  final HostAction<void>? exportVideo;
  final HostAction<void>? exportBundle;

  /// The export sheet's Save: what happens to the rendered file. The
  /// editor's own shares it.
  final HostAction<ExportResult>? deliver;
  final HostAction<void>? help;

  /// The editor's way out (the top bar's back button). Not shown without it.
  final HostAction<void>? close;
}

typedef EditorWidgetBuilder = Widget Function(BuildContext context);

/// A panel a host adds (`PanelContribution`): a sidebar tab on wide windows,
/// a tool on the bottom bar of a phone.
class PanelContribution {
  const PanelContribution({
    required this.id,
    required this.title,
    required this.region,
    required this.builder,
    this.icon,
    this.order = 0,
  });

  final String id;
  final String title;
  final IconData? icon;
  final PanelRegion region;
  final int order;
  final EditorWidgetBuilder builder;
}

enum PanelRegion { media, inspector, bottom }

/// A button a host adds to the top bar (`ToolbarContribution`).
class ToolbarContribution {
  const ToolbarContribution({
    required this.id,
    required this.label,
    required this.onSelect,
    this.icon,
    this.region = ToolbarRegion.right,
    this.order = 0,
  });

  final String id;
  final String label;
  final IconData? icon;
  final ToolbarRegion region;
  final int order;
  final void Function(EditorController controller) onSelect;
}

enum ToolbarRegion { left, center, right }

/// A section a host adds to the inspector for the items it applies to
/// (`InspectorContribution`).
class InspectorContribution {
  const InspectorContribution({
    required this.id,
    required this.title,
    required this.builder,
    this.when,
    this.order = 0,
  });

  final String id;
  final String title;
  final int order;
  final bool Function(TimelineItem item)? when;
  final Widget Function(BuildContext context, TimelineItem item) builder;
}

/// What a contributed menu entry acts on.
sealed class MenuTarget {
  const MenuTarget();
}

class ClipTarget extends MenuTarget {
  const ClipTarget(this.item);
  final TimelineItem item;
}

class TrackTarget extends MenuTarget {
  const TrackTarget(this.track);
  final Track track;
}

class MediaTarget extends MenuTarget {
  const MediaTarget(this.media);
  final MediaAsset media;
}

class TimelineTarget extends MenuTarget {
  const TimelineTarget(this.frame);
  final int frame;
}

/// An entry a host adds to a clip's, track's, media item's or the
/// timeline's menu (`MenuContribution`).
class MenuContribution<T extends MenuTarget> {
  const MenuContribution({
    required this.id,
    required this.label,
    required this.onSelect,
    this.icon,
    this.when,
    this.order = 0,
  });

  final String id;
  final String label;
  final IconData? icon;
  final int order;
  final bool Function(T target)? when;
  final void Function(EditorController controller, T target) onSelect;

  bool appliesTo(MenuTarget target) =>
      target is T && (when?.call(target) ?? true);
}

/// Built-in pieces a host can replace outright (`ReplaceableSlot`).
enum ReplaceableSlot {
  toolbar,
  mediaSidebar,
  propertiesSidebar,
  preview,
  timeline,
}

@immutable
class EditorContributions {
  const EditorContributions({
    this.panels = const [],
    this.toolbar = const [],
    this.inspector = const [],
    this.menus = const [],
    this.components = const {},
  });

  final List<PanelContribution> panels;
  final List<ToolbarContribution> toolbar;
  final List<InspectorContribution> inspector;
  final List<MenuContribution> menus;
  final Map<ReplaceableSlot, EditorWidgetBuilder> components;

  List<MenuContribution> menusFor(MenuTarget target) => [
    for (final entry in menus)
      if (entry.appliesTo(target)) entry,
  ]..sort((a, b) => a.order.compareTo(b.order));
}

/// The host's customization, as signals every part of the UI reads. The
/// `EmbeddableCutEditor` widget writes it from its parameters.
class EditorCustomization {
  final features = signal(const EditorFeatures());
  final actions = signal(const EditorActions());
  final contributions = signal(const EditorContributions());
}
