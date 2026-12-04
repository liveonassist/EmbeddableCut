/**
 * Adapter exports for projects dependencies.
 * Editor modules should import projects stores/services from here.
 */

export { useProjectStore } from '@/features/projects/stores/project-store'
export {
  formatFpsValue,
  getProjectFpsOptions,
  resolveAutoMatchProjectFps,
} from '@/features/projects/utils/project-fps'
