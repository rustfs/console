"use client"

import * as React from "react"
import { usePermissions } from "@/hooks/use-permissions"
import { useSyncExternalStore } from "react"
import { TaskManager, type TaskManagerApi } from "@/lib/task-manager"
import { createUploadTaskHelpers, type UploadTask, type UploadTaskHelpers } from "@/lib/upload-task"
import { useAdminOptional } from "@/contexts/api-context"

export type AnyTask = UploadTask

const emptyTasks: readonly AnyTask[] = []
const emptyManager: TaskManagerApi<AnyTask> = {
  getTasks: () => emptyTasks,
  enqueue: () => {},
  cancelTask: () => false,
  pauseTask: () => false,
  resumeTask: () => false,
  cancelAll: () => {},
  removeFinishedTask: () => false,
  clearFinishedTasks: () => {},
  dispose: () => {},
  subscribe: () => () => {},
}

const TaskContext = React.createContext<{
  taskManager: TaskManagerApi<AnyTask>
  addUploadFiles: (...args: Parameters<UploadTaskHelpers["createTasks"]>) => void
  isTaskPanelOpen: boolean
  setTaskPanelOpen: (open: boolean) => void
}>({
  taskManager: emptyManager,
  addUploadFiles: () => {},
  isTaskPanelOpen: false,
  setTaskPanelOpen: () => {},
})

type ManagerState = {
  manager: TaskManager<AnyTask>
  uploadHelpers: ReturnType<typeof createUploadTaskHelpers>
} | null

export function TaskProvider({ children }: { children: React.ReactNode }) {
  const client = useAdminOptional()
  const { checkCapability } = usePermissions()
  const [isTaskPanelOpen, setTaskPanelOpen] = React.useState(false)
  const [managerState, setManagerState] = React.useState<ManagerState>(null)

  React.useEffect(() => {
    if (!client) {
      setManagerState(null)
      return
    }
    const uploadHelpers = createUploadTaskHelpers(client.objects, {
      chunkSize: 16,
      maxRetries: 3,
      retryDelay: 1000,
      checkCapability,
    })
    const manager = new TaskManager<AnyTask>({
      handlers: {
        upload: uploadHelpers.handler,
      },
      maxConcurrent: 6,
      maxRetries: 3,
      retryDelay: 1000,
    })
    setManagerState({ manager, uploadHelpers })

    return () => manager.dispose()
  }, [client, checkCapability])

  const taskManager = managerState?.manager ?? emptyManager

  const addUploadFiles = React.useCallback(
    (items: Parameters<UploadTaskHelpers["createTasks"]>[0], bucketName: string) => {
      if (!managerState) return
      const { manager, uploadHelpers } = managerState
      const allTasks = manager.getTasks()
      const activeKeys = new Set(
        allTasks
          .filter(
            (task): task is UploadTask =>
              task.kind === "upload" &&
              (task.status === "pending" ||
                task.status === "running" ||
                task.status === "paused" ||
                task.status === "canceling"),
          )
          .map((task) => `${task.bucketName}/${task.key}`),
      )
      const newTasks = uploadHelpers
        .createTasks(items, bucketName)
        .filter((t) => !activeKeys.has(`${t.bucketName}/${t.key}`))
      manager.enqueue(newTasks)
    },
    [managerState],
  )

  const value = React.useMemo(
    () => ({
      taskManager,
      addUploadFiles,
      isTaskPanelOpen,
      setTaskPanelOpen,
    }),
    [taskManager, addUploadFiles, isTaskPanelOpen],
  )

  return <TaskContext.Provider value={value}>{children}</TaskContext.Provider>
}

export function useTaskManager() {
  const { taskManager } = React.useContext(TaskContext)
  return taskManager
}

export function useTasks() {
  const { taskManager } = React.useContext(TaskContext)
  const tasks = useSyncExternalStore(
    (cb) => taskManager.subscribe(cb),
    () => taskManager.getTasks(),
    () => taskManager.getTasks(),
  )
  return tasks
}

export function useAddUploadFiles() {
  const { addUploadFiles } = React.useContext(TaskContext)
  return addUploadFiles
}

export function useTaskPanelOpen() {
  const { isTaskPanelOpen, setTaskPanelOpen } = React.useContext(TaskContext)
  return { isTaskPanelOpen, setTaskPanelOpen }
}
