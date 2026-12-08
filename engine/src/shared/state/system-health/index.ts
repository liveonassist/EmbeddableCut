// SPDX-License-Identifier: MIT

export { startSystemHealthMonitor } from './monitor'
export {
  buildDiagnosticsReport,
  flushRegisteredCaches,
  registerCacheFlushHandler,
} from './recovery'
export { runEnvironmentSelfTest } from './self-test'
export { onSystemHealthChange, useSystemHealthStore } from './store'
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
} from './types'
