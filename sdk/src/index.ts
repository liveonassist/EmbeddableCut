// SPDX-License-Identifier: MIT

/**
 * EmbeddableCut's SDK. `createEditor` drives the engine with or without
 * a UI; the project document, schemas and extension types are the contracts
 * shared with the editor, the render service and other clients.
 */

export {
  createEditor,
  Editor,
  type EditOperation,
  type EditResult,
  type EditorEvents,
  type EditorOptions,
  type ExportRequest,
  type ExportResult,
  type ExportSettings,
  type FrameRequest,
  type LoadResult,
  type NewProject,
  type ProjectInfo,
  type ProjectUpdate,
  type WorkspaceKind,
} from './editor'
export {
  getPlatformSupport,
  type PlatformSupport,
} from '@embeddablecut/engine/infrastructure/browser/platform-support'
export { EditorError, type EditorErrorCode } from './errors'
export {
  ExtensionHost,
  requirementsOf,
  type EffectDefinition,
  type Extension,
  type GpuTransitionDefinition,
  type OperationHandler,
  type TransitionDefinition,
  type TransitionExtension,
  type TransitionRenderer,
  type UiContributions,
} from './extensions'
export {
  MediaApi,
  clearUrlMediaCache,
  setUrlMediaCacheBudget,
  type AddUrlResult,
  type AddUrlsOptions,
  type MediaAcceptOptions,
  type MediaAcceptPolicy,
  type MediaCandidate,
  type MediaProvider,
  type MediaResolveReason,
  type MediaResolver,
  type MediaSourcePolicy,
  type ResolvedMediaSource,
  type UrlMedia,
} from './media'
export {
  GpuApi,
  type GpuAdapterOption,
  type GpuAdapterSummary,
  type GpuChooser,
  type GpuDecodeTelemetry,
  type GpuDeviceChange,
  type GpuDeviceGoneCause,
  type GpuErrorEvent,
  type GpuFallbackReason,
  type GpuFrameUploadPath,
  type GpuLimitsSummary,
  type GpuOptions,
  type GpuPath,
  type GpuPowerPreference,
  type GpuPreference,
  type GpuRecoveryState,
  type GpuSelection,
  type GpuSelectionState,
  type GpuStatus,
} from './gpu'
export {
  NetworkApi,
  type NetworkOptions,
  type NetworkPriority,
  type NetworkPurpose,
  type NetworkStats,
  type NetworkTarget,
} from './network'
export { BUNDLE_MIME_TYPE } from './bundle'
export type { GpuEffectsPolicy } from '@embeddablecut/engine/headless/gpu-effects-policy'
export type { CanvasFraming } from '@embeddablecut/engine/features/timeline/stores/actions/project-settings-actions'
export { SDK_VERSION } from './version'
export type {
  CpuPlaybackHealth,
  DiagnosticsReport,
  EnvironmentSelfTestResult,
  GpuVramHealth,
  HealthDomain,
  HealthIssue,
  HealthIssueCode,
  HealthLevel,
  HealthRecoveryActionId,
  MemoryStorageHealth,
  NetworkHealth,
  SystemHealthSnapshot,
} from '@embeddablecut/engine/shared/state/system-health/index'
export type {
  EditGuards,
  GuardedEdit,
} from '@embeddablecut/engine/features/timeline/stores/edit-guards'
export type {
  AppSettingKey,
  AppSettingValues,
  SettingsPolicy,
} from '@embeddablecut/engine/features/settings/stores/settings-policy'
export * from './bridge/index'
export {
  PROJECT_DOCUMENT_FORMAT,
  SCHEMA_VERSIONS,
  SchemaError,
  readProjectDocument,
  writeProjectDocument,
  type AssetRecord,
  type AssetSource,
  type DocumentWarning,
  type ExtensionRequirement,
  type ProjectDocument,
  type SchemaErrorCode,
  type SchemaIssue,
} from '@embeddablecut/engine/schema/index'
