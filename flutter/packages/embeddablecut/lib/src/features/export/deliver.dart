// SPDX-License-Identifier: MIT
//
// Where a finished file goes when the host doesn't take it: the share sheet
// on phones and tablets, a save dialog on desktops, as a browser downloads.

import 'dart:io';
import 'dart:ui' show Rect;

import 'package:file_selector/file_selector.dart';
import 'package:path/path.dart' as p;
import 'package:share_plus/share_plus.dart';

/// Shares or saves [file] as [fileName], with [extras] (a subtitle sidecar)
/// beside it. False when the person dismissed the dialog.
Future<bool> deliverFile(
  File file, {
  required String fileName,
  required String mimeType,
  List<(File, String)> extras = const [],
  Rect? origin,
}) async {
  if (Platform.isAndroid || Platform.isIOS) {
    final result = await SharePlus.instance.share(
      ShareParams(
        files: [
          XFile(file.path, mimeType: mimeType),
          for (final (extra, _) in extras) XFile(extra.path),
        ],
        fileNameOverrides: [fileName, for (final (_, name) in extras) name],
        sharePositionOrigin: origin,
      ),
    );
    return result.status != ShareResultStatus.dismissed;
  }
  final location = await getSaveLocation(suggestedName: fileName);
  if (location == null) return false;
  await file.copy(location.path);
  final base = p.withoutExtension(location.path);
  for (final (extra, name) in extras) {
    await extra.copy('$base${p.extension(name)}');
  }
  return true;
}
