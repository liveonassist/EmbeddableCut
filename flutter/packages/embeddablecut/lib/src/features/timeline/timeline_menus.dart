// SPDX-License-Identifier: MIT
//
// The timeline's context menus: a clip's (item-context-menu-full.svelte), a
// track header's (track-header.svelte), and a gap's or the empty timeline's
// (timeline-track-gap-context-menu.svelte). Each built-in entry honors its
// feature id; a host's `MenuContribution`s go in before the destructive end,
// as on the web.

import 'dart:async';

import 'package:flutter/foundation.dart'
    show defaultTargetPlatform, TargetPlatform;

import '../../controller.dart';
import '../../host/customization.dart';
import '../../models/timeline.dart';
import '../../widgets/ec_menu.dart';
import 'timeline_math.dart';
import 'timeline_services.dart';

bool get _mac =>
    defaultTargetPlatform == TargetPlatform.macOS ||
    defaultTargetPlatform == TargetPlatform.iOS;

String _key(TimelineServices t, String hotkey) =>
    formatHotkey(t.hotkeys.binding(hotkey), mac: _mac);

List<EcMenuEntry> _contributed(
  EditorController controller,
  EditorCustomization customization,
  MenuTarget target,
) {
  final entries = customization.contributions.peek().menusFor(target);
  if (entries.isEmpty) return const [];
  return [
    for (final entry in entries)
      EcMenuItem(
        label: entry.label,
        icon: entry.icon,
        onSelected: () => entry.onSelect(controller, target),
      ),
    const EcMenuSeparator(),
  ];
}

void _run(Future<Object?> future) => unawaited(future.catchError((_) => null));

/// A clip's menu. [closerToStart] says which edge the pointer was nearer,
/// for Join with Previous or Next.
List<EcMenuEntry> clipMenu(
  TimelineServices t,
  EditorController controller,
  TimelineItem item, {
  required bool closerToStart,
}) {
  final engine = t.engine;
  final session = t.session;
  final features = t.customization.features.peek();
  final byId = engine.items.peek();
  final selected = engine.selectedItemIds.peek();
  final selectedItems = [for (final id in selected) ?byId[id]];
  final isSelected = selected.contains(item.id);
  bool shown(String id) =>
      features.mode(id, items: [item]) != FeatureMode.hidden;
  bool locked(String id) =>
      features.mode(id, items: [item]) == FeatureMode.locked;
  final entries = <EcMenuEntry>[];

  // Join
  final trackItems = engine.itemsByTrack.peek()[item.trackId] ?? const [];
  final (left, right) = editNeighbors(item, trackItems, const [], byId);
  final joinLeft = left != null && canJoinItems(left, item);
  final joinRight = right != null && canJoinItems(item, right);
  final showLeft = joinLeft && (closerToStart || !joinRight);
  final showRight = joinRight && (!closerToStart || !joinLeft);
  final joinSelected = selectedItems.length >= 2 && canJoinAll(selectedItems);
  if ((showLeft || showRight || joinSelected) && shown('clip.join')) {
    if (showLeft) {
      entries.add(
        EcMenuItem(
          label: t.tr('timeline.contextMenu.joinWithPrevious'),
          shortcut: 'J',
          enabled: !locked('clip.join'),
          onSelected: () => _run(session.joinItems([left.id, item.id])),
        ),
      );
    }
    if (showRight) {
      entries.add(
        EcMenuItem(
          label: t.tr('timeline.contextMenu.joinWithNext'),
          shortcut: 'J',
          enabled: !locked('clip.join'),
          onSelected: () => _run(session.joinItems([item.id, right.id])),
        ),
      );
    }
    if (joinSelected) {
      entries.add(
        EcMenuItem(
          label: t.tr('timeline.contextMenu.joinSelected'),
          shortcut: 'J',
          enabled: !locked('clip.join'),
          onSelected: () => _run(session.joinItems(selected)),
        ),
      );
    }
    entries.add(const EcMenuSeparator());
  }

  // Link
  final canLink = canLinkSelection(byId, selected);
  final canUnlink = selected.any(
    (id) =>
        byId[id] != null && linkedItemIds(byId.values, byId[id]!).length > 1,
  );
  if ((canLink || canUnlink) && shown('clip.link')) {
    if (canLink) {
      entries.add(
        EcMenuItem(
          label: t.tr('timeline.contextMenu.linkClips'),
          shortcut: _key(t, 'LINK_AUDIO_VIDEO'),
          enabled: !locked('clip.link'),
          onSelected: () => _run(t.invoke('timeline.linkItems', [selected])),
        ),
      );
    }
    if (canUnlink) {
      entries.add(
        EcMenuItem(
          label: t.tr('timeline.contextMenu.unlinkClips'),
          shortcut: _key(t, 'UNLINK_AUDIO_VIDEO'),
          enabled: !locked('clip.link'),
          onSelected: () => _run(t.invoke('timeline.unlinkItems', [selected])),
        ),
      );
    }
    entries.add(const EcMenuSeparator());
  }

  // Media
  if ((item.type == ItemType.video || item.type == ItemType.audio) &&
      shown('clip.reverse')) {
    entries
      ..add(
        EcMenuItem(
          label: item.isReversed
              ? t.tr('timeline.contextMenu.unreverse')
              : t.tr('timeline.contextMenu.reverse'),
          enabled: !locked('clip.reverse'),
          onSelected: () => _run(
            t.invoke('timeline.reverseItems', [
              selected.isNotEmpty ? selected : [item.id],
            ]),
          ),
        ),
      )
      ..add(const EcMenuSeparator());
  }
  final playhead = engine.currentFrame.peek();
  if (item.type == ItemType.video &&
      playhead > item.from &&
      playhead < item.end &&
      shown('clip.freeze-frame')) {
    entries
      ..add(
        EcMenuItem(
          label: t.tr('timeline.contextMenu.insertFreezeFrame'),
          shortcut: 'Shift+F',
          enabled: !locked('clip.freeze-frame'),
          onSelected: () =>
              _run(t.invoke('timeline.insertFreezeFrame', [item.id, playhead])),
        ),
      )
      ..add(const EcMenuSeparator());
  }

  // Compound clips
  final isComposition =
      item.compositionId != null &&
      (item.type == ItemType.composition || item.type == ItemType.audio);
  if ((isComposition || isSelected) && shown('clip.compound')) {
    final off = locked('clip.compound');
    if (isComposition) {
      entries
        ..add(
          EcMenuItem(
            label: t.tr('timeline.contextMenu.openCompoundClip'),
            enabled: !off,
            onSelected: () => _run(
              t.invoke('timeline.openComposition', [
                item.compositionId,
                item.label,
                item.id,
              ]),
            ),
          ),
        )
        ..add(
          EcMenuItem(
            label: t.tr('timeline.contextMenu.dissolveCompoundClip'),
            enabled: !off,
            onSelected: () =>
                _run(t.invoke('timeline.dissolvePreComp', [item.id])),
          ),
        );
    }
    if (isSelected) {
      entries.add(
        EcMenuItem(
          label: t.tr('timeline.contextMenu.createCompoundClip'),
          enabled: !off,
          onSelected: () =>
              _run(t.invoke('timeline.createPreComp', [null, selected])),
        ),
      );
    }
    entries.add(const EcMenuSeparator());
  }

  entries.addAll(_contributed(controller, t.customization, ClipTarget(item)));

  // Delete
  if (shown('clip.ripple-delete')) {
    entries.add(
      EcMenuItem(
        label: t.tr('timeline.contextMenu.rippleDelete'),
        shortcut: _mac ? 'Cmd+Del' : 'Ctrl+Del',
        enabled: isSelected && !locked('clip.ripple-delete'),
        onSelected: () => _run(session.rippleDeleteSelection()),
      ),
    );
  }
  if (shown('clip.delete')) {
    entries.add(
      EcMenuItem(
        label: t.tr('common.delete'),
        shortcut: 'Del',
        enabled: isSelected && !locked('clip.delete'),
        onSelected: () => _run(session.deleteSelection()),
      ),
    );
  }
  return _trim(entries);
}

/// A track header's menu. [toggles] adds the header's buttons, for a
/// phone's narrow headers that have no room for them.
List<EcMenuEntry> trackMenu(
  TimelineServices t,
  EditorController controller,
  Track track, {
  bool toggles = false,
}) {
  final features = t.customization.features.peek();
  final tracks = t.engine.tracks.peek();
  FeatureMode mode(String id) => features.mode(id, track: track);
  final entries = <EcMenuEntry>[];
  if (toggles) {
    final disabled = isTrackDisabled(track);
    entries
      ..add(
        EcMenuCheckboxItem(
          label: disabled
              ? t.tr('timeline.trackHeader.enableTrack')
              : t.tr('timeline.trackHeader.disableTrack'),
          checked: !disabled,
          onChanged: (_) => _run(t.toggleTrack(track.id, 'disabled')),
        ),
      )
      ..add(
        EcMenuCheckboxItem(
          label: t.tr('timeline.trackHeader.soloTrack'),
          checked: track.solo,
          onChanged: (_) => _run(t.toggleTrack(track.id, 'solo')),
        ),
      )
      ..add(
        EcMenuCheckboxItem(
          label: t.tr('timeline.trackHeader.lockTrack'),
          checked: track.locked,
          onChanged: (_) => _run(t.toggleTrack(track.id, 'lock')),
        ),
      )
      ..add(
        EcMenuCheckboxItem(
          label: t.tr('timeline.trackHeader.enableSyncLock'),
          checked: track.syncLock,
          onChanged: (_) => _run(t.toggleTrack(track.id, 'syncLock')),
        ),
      )
      ..add(const EcMenuSeparator());
  }
  if (mode('track.close-gaps') != FeatureMode.hidden) {
    entries.add(
      EcMenuItem(
        label: t.tr('timeline.trackHeader.closeAllGaps'),
        enabled: mode('track.close-gaps') == FeatureMode.on,
        onSelected: () =>
            _run(t.invoke('timeline.closeAllGapsOnTrack', [track.id])),
      ),
    );
  }
  if (mode('track.add') != FeatureMode.hidden) {
    final on = mode('track.add') == FeatureMode.on;
    entries
      ..add(const EcMenuSeparator())
      ..add(
        EcMenuItem(
          label: t.tr('timeline.trackHeader.addVideoTrack'),
          enabled: on,
          onSelected: () => _run(t.addTrack('video')),
        ),
      )
      ..add(
        EcMenuItem(
          label: t.tr('timeline.trackHeader.addAudioTrack'),
          enabled: on,
          onSelected: () => _run(t.addTrack('audio')),
        ),
      );
  }
  final contributed = _contributed(
    controller,
    t.customization,
    TrackTarget(track),
  );
  if (contributed.isNotEmpty) {
    entries
      ..add(const EcMenuSeparator())
      ..addAll(contributed);
  }
  if (mode('track.delete') != FeatureMode.hidden) {
    final on = mode('track.delete') == FeatureMode.on;
    final byTrack = t.engine.itemsByTrack.peek();
    final empty = tracks.where((tr) => (byTrack[tr.id]?.isEmpty ?? true));
    final canDeleteEmpty = empty.length < tracks.length
        ? empty.isNotEmpty
        : empty.length > 1;
    entries
      ..add(const EcMenuSeparator())
      ..add(
        EcMenuItem(
          label: t.tr('timeline.trackHeader.deleteTrack'),
          enabled: on && tracks.length > 1,
          onSelected: () => _run(t.removeTracks([track.id])),
        ),
      )
      ..add(
        EcMenuItem(
          label: t.tr('timeline.trackHeader.deleteEmptyTracks'),
          enabled: on && canDeleteEmpty,
          onSelected: () => _run(
            t.call('timeline.removeEmptyTracks', {'contextTrackId': track.id}),
          ),
        ),
      );
  }
  return _trim(entries);
}

/// The menu on empty track space: Ripple Delete for a gap between clips,
/// then a host's timeline entries.
List<EcMenuEntry> gapMenu(
  TimelineServices t,
  EditorController controller, {
  required String trackId,
  required int frame,
}) {
  final items = t.engine.itemsByTrack.peek()[trackId] ?? const [];
  final inGap =
      items.any((item) => item.from > frame) &&
      !items.any((item) => item.covers(frame));
  return _trim([
    if (inGap)
      EcMenuItem(
        label: t.tr('timeline.contextMenu.rippleDelete'),
        onSelected: () =>
            _run(t.invoke('timeline.closeGapAtPosition', [trackId, frame])),
      ),
    if (inGap) const EcMenuSeparator(),
    ..._contributed(controller, t.customization, TimelineTarget(frame)),
  ]);
}

/// Drops separators at either end and doubled ones.
List<EcMenuEntry> _trim(List<EcMenuEntry> entries) {
  final out = <EcMenuEntry>[];
  for (final entry in entries) {
    if (entry is EcMenuSeparator &&
        (out.isEmpty || out.last is EcMenuSeparator)) {
      continue;
    }
    out.add(entry);
  }
  while (out.isNotEmpty && out.last is EcMenuSeparator) {
    out.removeLast();
  }
  return out;
}
