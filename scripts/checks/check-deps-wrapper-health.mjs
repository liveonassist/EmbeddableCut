#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  collectSourceFiles,
  collectSpecifiers,
  displayPath,
  moduleId,
  resolveImportTarget,
  resolveRelativeSpecifier,
} from './source-tree.mjs';

const CONTRACT_FILE_REGEX = /-contract\.(ts|tsx)$/;
const WRAPPER_EXPORT_REGEX = /^export\s+\*\s+from\s+["'](\.\/[^"']+-contract(?:\.[a-z]+)?)["'];?$/;

const args = new Set(process.argv.slice(2));
const jsonOutput = args.has('--json');
const failOnUnused = args.has('--fail-on-unused');

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function detectWrapperContractSpecifier(source) {
  const stripped = stripComments(source)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');

  const match = stripped.match(WRAPPER_EXPORT_REGEX);
  return match?.[1] ?? null;
}

function getDepsFileMeta(absolutePath) {
  const match = moduleId(absolutePath).match(/^src\/features\/([^/]+)\/deps\/(.+)$/);
  if (!match) return null;

  const ownerFeature = match[1];
  const depsFilePath = match[2];
  const isContractFile = CONTRACT_FILE_REGEX.test(path.basename(depsFilePath));
  return {
    ownerFeature,
    relativePath: displayPath(absolutePath),
    isContractFile,
    absolutePath,
  };
}

function main() {
  const allSourceFiles = collectSourceFiles();
  const depsFiles = collectSourceFiles('features')
    .map(getDepsFileMeta)
    .filter(Boolean);

  const importersByTarget = new Map();
  for (const file of allSourceFiles) {
    const source = fs.readFileSync(file, 'utf8');
    const specifiers = collectSpecifiers(source);
    for (const specifier of specifiers) {
      const target = resolveImportTarget(file, specifier);
      if (!target) continue;

      if (!importersByTarget.has(target)) {
        importersByTarget.set(target, new Set());
      }
      importersByTarget.get(target).add(file);
    }
  }

  const wrappers = [];
  for (const file of depsFiles) {
    if (file.isContractFile) continue;

    const source = fs.readFileSync(file.absolutePath, 'utf8');
    const contractSpecifier = detectWrapperContractSpecifier(source);
    if (!contractSpecifier) continue;

    const contractPath = resolveRelativeSpecifier(file.absolutePath, contractSpecifier);
    const importerSet = importersByTarget.get(file.absolutePath) ?? new Set();
    const importers = [...importerSet]
      .filter((importer) => importer !== file.absolutePath)
      .map(displayPath)
      .sort();

    wrappers.push({
      file: file.relativePath,
      contract: contractPath
        ? displayPath(contractPath)
        : null,
      importers,
      importerCount: importers.length,
      ownerFeature: file.ownerFeature,
    });
  }

  wrappers.sort((a, b) => {
    if (a.importerCount !== b.importerCount) {
      return a.importerCount - b.importerCount;
    }
    return a.file.localeCompare(b.file);
  });

  const unusedWrappers = wrappers.filter((wrapper) => wrapper.importerCount === 0);

  if (jsonOutput) {
    console.log(JSON.stringify({
      scannedDepsFiles: depsFiles.length,
      passThroughWrappers: wrappers.length,
      unusedPassThroughWrappers: unusedWrappers.length,
      wrappers,
    }, null, 2));
  } else {
    console.log(
      `Deps wrapper health: ${wrappers.length} pass-through wrappers, ${unusedWrappers.length} unused.`
    );
    if (unusedWrappers.length > 0) {
      for (const wrapper of unusedWrappers) {
        const contract = wrapper.contract ?? '(unresolved contract)';
        console.log(`- [UNUSED] ${wrapper.file} -> ${contract}`);
      }
    }
  }

  if (failOnUnused && unusedWrappers.length > 0) {
    process.exit(1);
  }
}

main();
