// SPDX-License-Identifier: MIT

import 'dart:convert';
import 'dart:io';

import 'package:embeddablecut/embeddablecut.dart';
import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';

void main() => runApp(const ExampleApp());

class ExampleApp extends StatelessWidget {
  const ExampleApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'EmbeddableCut',
    debugShowCheckedModeBanner: false,
    theme: buildEditorTheme(EcTheme.dark),
    home: const EditorScreen(),
  );
}

/// One project, kept in the app's documents as JSON: the host owns storage.
class EditorScreen extends StatefulWidget {
  const EditorScreen({super.key});

  @override
  State<EditorScreen> createState() => _EditorScreenState();
}

class _EditorScreenState extends State<EditorScreen> {
  final controller = EditorController(productName: 'EmbeddableCut');

  Future<File> get _projectFile async =>
      File('${(await getApplicationDocumentsDirectory()).path}/project.json');

  @override
  void initState() {
    super.initState();
    _open();
  }

  Future<void> _open() async {
    await controller.ready;
    final file = await _projectFile;
    if (await file.exists()) {
      await controller.loadDocument(
        jsonDecode(await file.readAsString()) as Map<String, Object?>,
      );
      return;
    }
    await controller.createProject(
      name: 'Untitled',
      width: 1920,
      height: 1080,
      fps: 30,
    );
    // A clip to start with, for checking on a device without a picker.
    const smokeMedia = String.fromEnvironment('SMOKE_MEDIA');
    if (smokeMedia.isEmpty) return;
    final [added] = await controller.addFiles([File(smokeMedia)]);
    if (added.asset case final asset?) {
      await controller.apply([
        {'op': 'addClip', 'mediaId': asset.id},
      ]);
    }
  }

  Future<void> _save(EditorController controller, SaveTrigger trigger) async {
    final document = await controller.toDocument();
    await (await _projectFile).writeAsString(jsonEncode(document));
    await controller.markSaved();
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      bottom: false,
      child: EmbeddableCutEditor(
        controller: controller,
        actions: EditorActions(save: HostAction(_save)),
      ),
    ),
  );
}
