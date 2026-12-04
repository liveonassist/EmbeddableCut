// SPDX-License-Identifier: MIT

import 'package:flutter/widgets.dart';

import 'lucide.g.dart';

export 'lucide.g.dart';

/// The Lucide icon a host names, as `ui.setActions` names them: kebab-case
/// (`hard-drive-download`), or the component's name (`HardDriveDownload`).
/// Null when Lucide 0.479.0 has no such icon.
IconData? lucideByName(String name) {
  final kebab = name
      .trim()
      .replaceAllMapped(
        RegExp(r'([a-z0-9])([A-Z])'),
        (m) => '${m.group(1)}-${m.group(2)}',
      )
      .replaceAllMapped(
        RegExp(r'([a-zA-Z])([0-9])'),
        (m) => '${m.group(1)}-${m.group(2)}',
      )
      .toLowerCase();
  return lucideIconsByName[kebab] ?? lucideIconsByName[name.toLowerCase()];
}
