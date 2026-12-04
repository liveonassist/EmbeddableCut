// SPDX-License-Identifier: MIT
//
// The timeline's sizes and the colors its web twin writes as literals or
// Tailwind palette classes rather than theme tokens. Token colors (primary,
// border, the clip hues) come from `context.ec`; these are the rest, each
// with the CSS it comes from.

import 'dart:ui' show Color;

import '../../theme/css_color.dart';

/// `EDITOR_LAYOUT` (engine/src/config/editor-layout.ts, the `compact`
/// preset the editor ships) and the timeline's own constants.
abstract final class TimelineMetrics {
  /// `timelineHeaderHeight`
  static const headerHeight = 40.0;

  /// `timelineTracksHeaderHeight`: the sidebar's row beside the ruler.
  static const tracksHeaderHeight = 34.0;

  /// `timelineRulerHeight`
  static const rulerHeight = 34.0;

  /// `timelineSidebarWidth`
  static const sidebarWidth = 288.0;

  /// A phone's track headers: name and state, the rest in the menu.
  static const compactSidebarWidth = 64.0;

  /// `timelineClipLabelRowHeight`
  static const clipLabelRowHeight = 24.0;

  /// `toolbarButtonSize`
  static const toolbarButtonSize = 20.0;

  /// `IO_LANE_HEIGHT` (timeline-markers.ts)
  static const ioLaneHeight = 12.0;

  /// `TRACK_SECTION_DIVIDER_HEIGHT`
  static const sectionDividerHeight = 3.0;

  /// The navigator under the tracks: `h-5`.
  static const navigatorHeight = 20.0;

  /// The new-track zones' least height (`Math.max(24, …)`).
  static const minZoneHeight = 24.0;

  static const minTrackHeight = 48.0;
  static const maxTrackHeight = 140.0;

  /// `DRAG_THRESHOLD_PIXELS`
  static const dragThreshold = 3.0;

  /// `BASE_SNAP_THRESHOLD_PIXELS`
  static const baseSnapThreshold = 8.0;

  /// The trim handles' drawn hit width on a pointer (`w-3`).
  static const handleWidth = 12.0;
}

/// Zoom levels: `level × 100` pixels per second (zoom-store.ts).
abstract final class TimelineZoom {
  static const min = 0.001;
  static const max = 2.0;
  static const pixelsPerSecondAt100 = 100.0;

  /// `WHEEL_ZOOM_FACTOR`
  static const wheelFactor = 1.15;

  /// timeline-content.svelte's `FINE_ZOOM_FACTOR`, for the zoom buttons.
  static const buttonFactor = 1.1;
}

Color _rgba(int r, int g, int b, double a) =>
    Color.from(alpha: a, red: r / 255, green: g / 255, blue: b / 255);

/// The timeline's literal colors, as the web writes them.
abstract final class TimelineColors {
  /// timeline-ruler-viewport-canvas.ts: major ticks, minor ticks, labels.
  static final rulerMajorTick = _rgba(255, 255, 255, 0.30);
  static final rulerMinorTick = _rgba(255, 255, 255, 0.14);
  static final rulerLabel = _rgba(255, 255, 255, 0.60);

  /// timeline-markers.svelte: `background: oklch(0.22 0 0 / 0.22)`.
  static final rulerBackground = oklch(0.22, 0, 0, 0.22);

  /// The IO lane's backdrop: `bg-black/25`.
  static const ioLaneBackdrop = Color(0x40000000);

  /// `WAVEFORM_FILL_COLOR` and `WAVEFORM_STROKE_COLOR` (timeline/constants.ts).
  static final waveformFill = _rgba(158, 107, 214, 0.5);
  static final waveformStroke = _rgba(158, 107, 214, 0.8);

  /// `.bg-waveform-gradient` (timeline/theme.css): edges, center.
  static final waveformGradientEdge = oklch(0.2, 0, 0);
  static final waveformGradientCenter = oklch(0.28, 0, 0);

  /// `bg-purple-500/30 border-purple-400` (adjustment layers).
  static final adjustmentFill = oklch(0.627, 0.265, 303.9, 0.3);
  static final adjustmentBorder = oklch(0.714, 0.203, 305.504);

  /// `bg-violet-600/40 border-violet-400` (compound clips).
  static final compositionFill = oklch(0.541, 0.281, 293.009, 0.4);
  static final compositionBorder = oklch(0.702, 0.183, 293.541);

  /// trim-handles.svelte's `TRIM_COLORS`, `RIPPLE_COLORS`, `ROLL_COLORS`
  /// and trim-constants.ts' `FREE_COLORS`, `CONSTRAINED_COLORS`.
  static final trim = EdgeColors(
    _rgba(255, 255, 255, 0.85),
    _rgba(255, 255, 255, 0.3),
    6,
    _rgba(255, 255, 255, 0.2),
  );
  static final ripple = EdgeColors(
    _rgba(251, 191, 36, 0.95),
    _rgba(251, 191, 36, 0.5),
    8,
    _rgba(251, 191, 36, 0.3),
  );
  static final roll = EdgeColors(
    _rgba(251, 191, 36, 0.9),
    _rgba(251, 191, 36, 0.6),
    8,
    _rgba(251, 191, 36, 0.35),
  );
  static final free = EdgeColors(
    _rgba(74, 222, 128, 0.9),
    _rgba(74, 222, 128, 0.5),
    8,
    _rgba(74, 222, 128, 0.3),
  );
  static final constrained = EdgeColors(
    _rgba(239, 68, 68, 0.9),
    _rgba(239, 68, 68, 0.5),
    8,
    _rgba(239, 68, 68, 0.3),
  );

  /// The hover skim line and its flag per tool
  /// (timeline-preview-scrubber-visual.svelte).
  static final skimLine = _rgba(255, 255, 255, 0.3);
  static final skimHandle = _rgba(255, 255, 255, 0.4);
  static final skimLineRazor = _rgba(239, 68, 68, 0.7);
  static final skimHandleRazor = _rgba(239, 68, 68, 0.8);
  static final skimLineStretch = _rgba(168, 85, 247, 0.7);
  static final skimHandleStretch = _rgba(168, 85, 247, 0.8);
  static final skimLineTrim = _rgba(234, 179, 8, 0.7);
  static final skimHandleTrim = _rgba(234, 179, 8, 0.8);

  /// The skim tooltip: `bg-black/80 text-white`.
  static const skimTooltip = Color(0xCC000000);

  /// transition-item.svelte at rest: `border-slate-100/80`, its ring
  /// `rgba(248,250,252,0.1)`, `bg-slate-50/70` top and `bg-slate-900/15`
  /// bottom hairlines.
  static final transitionBorder = oklch(0.968, 0.007, 247.896, 0.8);
  static final transitionRing = _rgba(248, 250, 252, 0.1);
  static final transitionTopLine = oklch(0.984, 0.003, 247.858, 0.7);
  static final transitionBottomLine = oklch(0.208, 0.042, 265.755, 0.15);

  /// marker-indicator.svelte: the selection outline and the drop shadow.
  static const markerSelection = Color(0xFFFFFFFF);
  static const markerShadow = Color(0x4D000000);

  /// keyframe-indicator.svelte: `text-amber-500 fill-amber-500/50`.
  static final keyframeIcon = oklch(0.769, 0.188, 70.08);

  /// stretch-handles.svelte: constrained `bg-red-300/95`.
  static final stretchConstrained = oklch(0.808, 0.114, 19.571, 0.95);
  static const stretchRing = Color(0x1FFFFFFF);

  /// clip-indicators.svelte's speed overlay `bg-black/50`, badges
  /// `bg-black/60`, the link chip `bg-black/55 text-white/90`.
  static const clipScrim = Color(0x80000000);
  static const badge = Color(0x99000000);
  static const linkChip = Color(0x8C000000);
  static const linkChipIcon = Color(0xE6FFFFFF);
  static const white = Color(0xFFFFFFFF);

  /// `text-sky-400` (the motion badge) and `bg-cyan-500/80` (mask).
  static final motion = oklch(0.746, 0.16, 232.661);
  static final mask = oklch(0.715, 0.143, 215.221, 0.8);

  /// marquee-overlay.svelte: `border-2 border-dashed border-primary
  /// bg-primary/10`.
  static const marqueeFillAlpha = 0.1;
}

/// One trim edge's look: the 2px edge, its glow, and the 8px fade inward.
class EdgeColors {
  const EdgeColors(this.edge, this.glow, this.glowBlur, this.fade);

  final Color edge;
  final Color glow;
  final double glowBlur;
  final Color fade;
}
