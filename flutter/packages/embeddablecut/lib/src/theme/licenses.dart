// SPDX-License-Identifier: MIT

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

var _registered = false;

/// Adds IBM Plex's OFL and Lucide's ISC license to the app's license page
/// (`showLicensePage`), as shipping the fonts asks. Safe to call repeatedly.
void registerEcLicenses() {
  if (_registered) return;
  _registered = true;
  LicenseRegistry.addLicense(() async* {
    const base = 'packages/embeddablecut/assets';
    yield LicenseEntryWithLineBreaks(const [
      'IBM Plex',
    ], await rootBundle.loadString('$base/fonts/OFL.txt'));
    yield LicenseEntryWithLineBreaks(const [
      'Lucide',
    ], await rootBundle.loadString('$base/icons/LICENSE-lucide.txt'));
  });
}
