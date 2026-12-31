"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiCloseCircleLine, RiDeleteBinLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { useTaskManager } from "@/contexts/task-context"
import type { AnyTask } from "@/contexts/task-context"

interface TaskItemProps {
  task: AnyTask
}

const statusMap: Record<string, string> = {
  pending: "waiting",
  running: "in progress",
  completed: "success",
  failed: "failed",
  canceled: "canceled",
  paused: "Paused",
  canceling: "Canceling",
}

export function TaskItem({ task }: TaskItemProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const taskManager = useTaskManager()

  const reason = task.status === "failed" ? task.recoveryReason : undefined
  const expired = reason === "EXPIRED"
  const statusKey = expired ? "Expired" : reason ? "Unconfirmed" : (statusMap[task.status] ?? "in progress")
  const statusText = `${t(task.actionLabel)} · ${t(statusKey)}`
  const isActive = task.status === "pending" || task.status === "running"
  const isFinished = task.status === "completed" || task.status === "failed" || task.status === "canceled"

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3 group">
        <div className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{task.displayName}</div>
        {isActive && (
          <Button variant="ghost" size="sm" onClick={() => taskManager.pauseTask(task.id)}>
            {t("Pause")}
          </Button>
        )}
        {(task.status === "paused" || task.status === "failed") && !expired && !task.cancelRequestId && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!!task.abortController}
            onClick={() => taskManager.resumeTask(task.id)}
          >
            {t(task.status === "paused" ? "Resume" : "Retry original request")}
          </Button>
        )}
        {task.status === "failed" && task.cancelRequestId && (
          <Button variant="ghost" size="sm" onClick={() => taskManager.cancelTask(task.id)}>
            {t("Refresh Status")}
          </Button>
        )}
        {(isActive ||
          task.status === "paused" ||
          (task.status === "failed" && (task.upload || task.createMayExist) && !task.cancelRequestId)) &&
          !expired &&
          !task.cancelDenied && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              aria-label={t("Cancel")}
              onClick={() => taskManager.cancelTask(task.id)}
            >
              <RiCloseCircleLine className="size-4" aria-hidden />
            </Button>
          )}
        {isFinished && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            aria-label={t("Delete Record")}
            onClick={() => taskManager.removeFinishedTask(task.id)}
          >
            <RiDeleteBinLine className="size-4 text-destructive" aria-hidden />
          </Button>
        )}
      </div>
      <Progress value={task.progress} className="h-[2px]" />
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <div>{formatBytes(task.file.size)}</div>
        <div>{statusText}</div>
      </div>
      {task.status === "failed" && task.error && !expired ? (
        <p className="break-words text-xs text-destructive" role="alert">
          {reason ?? task.error}
        </p>
      ) : null}
    </div>
  )
}
