// SPDX-License-Identifier: MIT
//
// ui/src/components/ui/dialog and alert-dialog: a `bg-black/80` overlay and a
// centered `max-w-lg gap-4 border bg-background p-6 shadow-lg sm:rounded-lg`
// panel, fading and zooming from 95% over 200ms. Under Tailwind's `sm` it
// spans the window square-cornered, headers center and footers stack, last
// action on top, as on the web.

import 'package:flutter/material.dart';
import 'package:signals_flutter/signals_flutter.dart';

import '../theme/ec_theme.dart';
import '../theme/lucide.g.dart';
import '../theme/motion.dart';
import '../theme/tokens.g.dart';
import '../theme/type.dart';
import 'ec_button.dart';
import 'ec_overlay.dart';
import 'ec_press.dart';

/// Opens a dialog: [title], [description], [body] and the footer's
/// [actions], with the web's close button unless [showClose] is false.
Future<T?> showEcDialog<T>({
  required BuildContext context,
  String? title,
  String? description,
  Widget? body,
  List<Widget> actions = const [],
  bool showClose = true,
  bool dismissible = true,
  double maxWidth = 512,
}) => _show<T>(
  context: context,
  dismissible: dismissible,
  builder: (context) => EcDialogPanel(
    maxWidth: maxWidth,
    showClose: showClose,
    children: [
      if (title != null || description != null)
        EcDialogHeader(title: title, description: description),
      ?body,
      if (actions.isNotEmpty) EcDialogFooter(actions: actions),
    ],
  ),
);

/// An AlertDialog: a question with [confirmLabel] and [cancelLabel]. True
/// when confirmed. No close button and no dismissing outside, as Radix's.
Future<bool> showEcAlertDialog({
  required BuildContext context,
  required String title,
  String? description,
  required String confirmLabel,
  String cancelLabel = 'Cancel',
  bool destructive = false,
}) async {
  final confirmed = await _show<bool>(
    context: context,
    dismissible: false,
    builder: (context) => EcDialogPanel(
      showClose: false,
      children: [
        EcDialogHeader(title: title, description: description, alert: true),
        EcDialogFooter(
          alert: true,
          actions: [
            EcButton(
              label: cancelLabel,
              variant: EcButtonVariant.outline,
              onPressed: () => Navigator.of(context).pop(false),
            ),
            EcButton(
              label: confirmLabel,
              variant: destructive
                  ? EcButtonVariant.destructive
                  : EcButtonVariant.primary,
              onPressed: () => Navigator.of(context).pop(true),
            ),
          ],
        ),
      ],
    ),
  );
  return confirmed ?? false;
}

Future<T?> _show<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  required bool dismissible,
}) {
  final duration = EcMotion.of(context, EcMotion.dialog);
  final themes = ecCaptureThemes(context, Navigator.of(context));
  return showGeneralDialog<T>(
    context: context,
    barrierDismissible: dismissible,
    barrierLabel: MaterialLocalizations.of(context).modalBarrierDismissLabel,
    barrierColor: ecBlack.withValues(alpha: 0.8),
    transitionDuration: duration,
    pageBuilder: (context, _, _) => themes.wrap(Builder(builder: builder)),
    transitionBuilder: (context, animation, _, child) {
      final eased = CurvedAnimation(
        parent: animation,
        curve: EcMotion.overlayCurve,
      );
      return FadeTransition(
        opacity: eased,
        child: ScaleTransition(
          scale: Tween(begin: EcMotion.overlayScale, end: 1.0).animate(eased),
          child: child,
        ),
      );
    },
  );
}

bool _wide(BuildContext context) =>
    MediaQuery.sizeOf(context).width >= EcTailwind.breakpointSm;

/// The dialog's panel: `grid gap-4 border bg-background p-6 shadow-lg`.
class EcDialogPanel extends StatelessWidget {
  const EcDialogPanel({
    super.key,
    required this.children,
    this.showClose = true,
    this.maxWidth = 512,
  });

  final List<Widget> children;
  final bool showClose;
  final double maxWidth;

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    final c = ec.colors;
    final radius = _wide(context)
        ? BorderRadius.circular(ec.radii.lg)
        : BorderRadius.zero;
    return Center(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: maxWidth),
        child: Material(
          type: MaterialType.transparency,
          child: Container(
            width: double.infinity,
            decoration: BoxDecoration(
              color: c.background,
              borderRadius: radius,
              border: Border.all(color: c.border),
              boxShadow: EcTailwind.shadowLg,
            ),
            child: DefaultTextStyle(
              style: EcType.base.copyWith(color: c.foreground),
              child: Stack(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      spacing: 16,
                      children: children,
                    ),
                  ),
                  if (showClose)
                    const Positioned(top: 16, right: 16, child: _Close()),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// `rounded-sm opacity-70 hover:opacity-100`, a 16px X.
class _Close extends StatefulWidget {
  const _Close();

  @override
  State<_Close> createState() => _CloseState();
}

class _CloseState extends State<_Close> {
  final _hovered = signal(false);

  @override
  Widget build(BuildContext context) {
    final ec = context.ec;
    return EcTapTarget(
      child: Semantics(
        button: true,
        label: MaterialLocalizations.of(context).closeButtonLabel,
        child: MouseRegion(
          onEnter: (_) => _hovered.value = true,
          onExit: (_) => _hovered.value = false,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => Navigator.of(context).maybePop(),
            child: SignalBuilder(
              builder: (context) => AnimatedOpacity(
                opacity: _hovered.value ? 1 : 0.7,
                duration: EcMotion.of(context, EcMotion.colors),
                curve: EcMotion.colorsCurve,
                child: Icon(
                  LucideIcons.x,
                  size: 16,
                  color: ec.colors.foreground,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Title and description. A dialog's title is `text-lg font-semibold
/// leading-none tracking-tight` under `space-y-1.5`; an alert's is
/// `text-lg font-semibold` under `space-y-2`.
class EcDialogHeader extends StatelessWidget {
  const EcDialogHeader({
    super.key,
    this.title,
    this.description,
    this.alert = false,
  });

  final String? title;
  final String? description;
  final bool alert;

  @override
  Widget build(BuildContext context) {
    final c = context.ec.colors;
    final align = _wide(context) ? TextAlign.left : TextAlign.center;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: alert ? 8 : 6,
      children: [
        if (title != null)
          Text(
            title!,
            textAlign: align,
            style: ecText(
              EcTailwind.textLg.size,
              weight: 600,
              height: alert ? EcTailwind.textLg.height : 1,
              tracking: alert ? 0 : EcTailwind.trackingTight,
              color: c.foreground,
            ),
          ),
        if (description != null)
          Text(
            description!,
            textAlign: align,
            style: EcType.sm.copyWith(color: c.mutedForeground),
          ),
      ],
    );
  }
}

/// `flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2`. In an
/// alert the cancel button, first, takes `mt-2 sm:mt-0`.
class EcDialogFooter extends StatelessWidget {
  const EcDialogFooter({super.key, required this.actions, this.alert = false});

  final List<Widget> actions;
  final bool alert;

  @override
  Widget build(BuildContext context) {
    if (_wide(context)) {
      return Row(
        mainAxisAlignment: MainAxisAlignment.end,
        spacing: 8,
        children: actions,
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = actions.length - 1; i >= 0; i--)
          Padding(
            padding: EdgeInsets.only(top: alert && i == 0 ? 8 : 0),
            child: actions[i],
          ),
      ],
    );
  }
}
