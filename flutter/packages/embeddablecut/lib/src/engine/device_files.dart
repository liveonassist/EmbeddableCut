// SPDX-License-Identifier: MIT
//
// The device files the engine reads media from, by an id that outlives the
// file's path. The engine's URL assets carry `device:<id>` as their key, so a
// project names its media the same way on every launch.

import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:mime/mime.dart';
import 'package:path/path.dart' as p;

/// How a file becomes media.
enum ImportMode {
  /// Read where it is. For files that stay put: a desktop's own folders.
  link,

  /// Copied into the app's storage first. Mobile pickers hand out copies in
  /// caches the system clears, and iOS moves the app's container on update.
  copy,
}

class DeviceFile {
  const DeviceFile({
    required this.id,
    required this.path,
    required this.fileName,
    required this.relative,
    this.mimeType,
  });

  factory DeviceFile.fromJson(Map<String, Object?> json) => DeviceFile(
    id: json['id'] as String,
    path: json['path'] as String,
    fileName: json['fileName'] as String,
    relative: json['relative'] as bool? ?? false,
    mimeType: json['mimeType'] as String?,
  );

  final String id;

  /// Relative to the app's storage when [relative], so it survives the
  /// container moving.
  final String path;
  final String fileName;
  final bool relative;
  final String? mimeType;

  Map<String, Object?> toJson() => {
    'id': id,
    'path': path,
    'fileName': fileName,
    'relative': relative,
    'mimeType': ?mimeType,
  };
}

class DeviceFiles {
  DeviceFiles._(this._root, this._entries);

  /// [root] holds the registry and copied media.
  static Future<DeviceFiles> open(Directory root) async {
    await root.create(recursive: true);
    final registry = File(p.join(root.path, 'files.json'));
    final entries = <String, DeviceFile>{};
    if (registry.existsSync()) {
      try {
        final json = jsonDecode(await registry.readAsString());
        for (final entry in (json as List).whereType<Map<String, Object?>>()) {
          final file = DeviceFile.fromJson(entry);
          entries[file.id] = file;
        }
      } on FormatException {
        // A registry cut short by a crash: its files are unreachable until
        // re-added, as the engine says of any missing media.
      }
    }
    return DeviceFiles._(root, entries);
  }

  final Directory _root;
  final Map<String, DeviceFile> _entries;

  DeviceFile? operator [](String id) => _entries[id];

  File fileOf(DeviceFile entry) =>
      File(entry.relative ? p.join(_root.path, entry.path) : entry.path);

  /// Registers [source] and returns its entry; [mode] says whether it's
  /// copied in first.
  Future<DeviceFile> add(
    File source, {
    required ImportMode mode,
    String? fileName,
  }) async {
    final id = _newId();
    final name = fileName ?? p.basename(source.path);
    final DeviceFile entry;
    if (mode == ImportMode.copy) {
      final media = Directory(p.join(_root.path, 'media'));
      await media.create(recursive: true);
      final relative = p.join('media', '$id${p.extension(name)}');
      await source.copy(p.join(_root.path, relative));
      entry = DeviceFile(
        id: id,
        path: relative,
        fileName: name,
        relative: true,
        mimeType: lookupMimeType(name),
      );
    } else {
      entry = DeviceFile(
        id: id,
        path: source.absolute.path,
        fileName: name,
        relative: false,
        mimeType: lookupMimeType(name),
      );
    }
    _entries[id] = entry;
    await _save();
    return entry;
  }

  /// Forgets [id], deleting its copy if it was copied in.
  Future<void> remove(String id) async {
    final entry = _entries.remove(id);
    if (entry == null) return;
    if (entry.relative) {
      final file = fileOf(entry);
      if (await file.exists()) await file.delete();
    }
    await _save();
  }

  Future<void> _save() async {
    final registry = File(p.join(_root.path, 'files.json'));
    final temp = File('${registry.path}.tmp');
    await temp.writeAsString(
      jsonEncode([for (final entry in _entries.values) entry.toJson()]),
      flush: true,
    );
    await temp.rename(registry.path);
  }

  static String _newId() {
    final random = Random.secure();
    return List.generate(
      16,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
  }
}
