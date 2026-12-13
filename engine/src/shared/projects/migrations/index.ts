/**
 * Project Migration System
 *
 * Handles upgrading projects from older schema versions to the current version.
 *
 * Architecture:
 * 1. Version-based migrations - For breaking changes, run once per version bump
 * 2. Normalization - Applied every load to ensure current defaults
 *
 * Usage:
 *   import { migrateProject, CURRENT_SCHEMA_VERSION } from '@/shared/projects/migrations';
 *
 *   const result = migrateProject(loadedProject);
 *   if (result.migrated) {
 *     await saveProject(result.project); // Persist the migrated version
 *   }
 */

import type { Project } from '@/types/project'
import type { MigrationResult, ProjectWarning } from './types'
import { CURRENT_SCHEMA_VERSION, ProjectSchemaTooNewError, ProjectSchemaTooOldError } from './types'
import { getMigrationsToApply } from './migrations'
import { normalizeProject, didNormalizationChange } from './normalize'
import { createLogger } from '@/shared/logging/logger'

const log = createLogger('Migrations')

// Re-export types and constants
export { CURRENT_SCHEMA_VERSION, ProjectSchemaTooNewError, ProjectSchemaTooOldError } from './types'
export type { ProjectWarning } from './types'

function getSchemaVersion(project: Project): number {
  const version = project.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new ProjectSchemaTooOldError(version)
  }
  return version
}

/**
 * Set the schema version on a project.
 */
function setSchemaVersion(project: Project, version: number): Project {
  return {
    ...project,
    schemaVersion: version,
  } as Project & { schemaVersion: number }
}

/**
 * Run version-based migrations on a project.
 */
function runMigrations(project: Project): {
  project: Project
  appliedMigrations: number[]
  fromVersion: number
} {
  const fromVersion = getSchemaVersion(project)
  const appliedMigrations: number[] = []

  if (fromVersion > CURRENT_SCHEMA_VERSION) {
    throw new ProjectSchemaTooNewError(fromVersion)
  }

  // Already at current version
  if (fromVersion === CURRENT_SCHEMA_VERSION) {
    return { project, appliedMigrations, fromVersion }
  }

  // Get and apply migrations in order
  const migrationsToApply = getMigrationsToApply(fromVersion, CURRENT_SCHEMA_VERSION)
  let migratedProject = project

  for (const migration of migrationsToApply) {
    if (import.meta.env.DEV) {
      log.warn(`Running migration v${migration.version}: ${migration.description}`)
    }
    try {
      migratedProject = migration.migrate(migratedProject)
      appliedMigrations.push(migration.version)
    } catch (error) {
      log.error(`Migration v${migration.version} failed:`, error)
      throw new Error(
        `Failed to migrate project from v${fromVersion} to v${migration.version}: ${error}`,
      )
    }
  }

  // Update schema version
  migratedProject = setSchemaVersion(migratedProject, CURRENT_SCHEMA_VERSION)

  return { project: migratedProject, appliedMigrations, fromVersion }
}

/**
 * Migrate and normalize a project.
 *
 * This is the main entry point for the migration system.
 * Call this when loading a project from storage.
 *
 * @param project - The project loaded from storage
 * @returns Migration result with the updated project and metadata
 */
export function migrateProject(project: Project): MigrationResult {
  // Step 1: Run version-based migrations
  const { project: migrated, appliedMigrations, fromVersion } = runMigrations(project)

  // Step 2: Normalize to apply current defaults, collecting non-fatal findings
  // (silent overlap repairs, un-renderable items) for callers that surface them.
  const warnings: ProjectWarning[] = []
  const normalized = normalizeProject(migrated, warnings)

  // Check if anything changed (migrations or normalization)
  const migratedByVersion = appliedMigrations.length > 0
  const migratedByNormalization = !migratedByVersion && didNormalizationChange(project, normalized)

  return {
    project: normalized,
    migrated: migratedByVersion || migratedByNormalization,
    appliedMigrations,
    fromVersion,
    toVersion: CURRENT_SCHEMA_VERSION,
    warnings,
  }
}
