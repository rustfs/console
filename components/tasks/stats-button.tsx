"use client"

import { Button } from "@/components/ui/button"
import { Drawer, DrawerClose, DrawerContent, DrawerHeader, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { Spinner } from "@/components/ui/spinner"
import { useTaskManager, useTasks, useTaskPanelOpen } from "@/contexts/task-context"
import { RiCheckLine, RiCloseLine } from "@remixicon/react"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { TaskPanel } from "./panel"
import { TaskHistory } from "./history"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"

export function TaskStatsButton({ bucket }: { bucket?: string }) {
  const { t } = useTranslation()
  const tasks = useTasks()
  const taskManager = useTaskManager()
  const { isTaskPanelOpen, setTaskPanelOpen } = useTaskPanelOpen()

  const pending = tasks.filter((task) => task.status === "pending" || task.status === "paused")
  const processing = tasks.filter((task) => task.status === "running" || task.status === "canceling")
  const completed = tasks.filter((task) => task.status === "completed")
  const failed = tasks.filter((task) => task.status === "failed")
  const active = pending.length + processing.length
  const total = tasks.length

  const [view, setView] = React.useState("local")
  const selected = view === "local" && !total ? "uploads" : view

  return (
    <Drawer open={isTaskPanelOpen} onOpenChange={setTaskPanelOpen} swipeDirection="right">
      <DrawerTrigger render={<Button variant="outline" />}>
        {total === 0 ? (
          t("Task Management")
        ) : active > 0 ? (
          <div className="flex items-center gap-2">
            <Spinner className="size-3 text-muted-foreground" />
            <span>
              {t("In Progress", {
                total,
                processing: processing.length,
                completed: completed.length,
              })}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <RiCheckLine className="size-4 text-primary" aria-hidden />
            <span>{t("Task Completed", { completed: completed.length, failed: failed.length })}</span>
          </div>
        )}
      </DrawerTrigger>
      <DrawerContent className="data-[swipe-axis=x]:[--drawer-content-width:92vw] data-[swipe-axis=x]:sm:[--drawer-content-width:26rem]">
        <DrawerHeader className="flex-row items-center justify-between gap-3 border-b p-5">
          <DrawerTitle className="text-xl font-semibold">{t("Task Management")}</DrawerTitle>
          <DrawerClose render={<Button variant="ghost" size="icon" aria-label={t("Close")} />}>
            <RiCloseLine aria-hidden />
          </DrawerClose>
        </DrawerHeader>
        <div className="p-5">
          <NativeSelect
            aria-label={t("Task Management")}
            value={selected}
            onChange={(event) => setView(event.target.value)}
          >
            {total > 0 && <NativeSelectOption value="local">{t("Local")}</NativeSelectOption>}
            <NativeSelectOption value="uploads">{t("Upload")}</NativeSelectOption>
            {bucket && <NativeSelectOption value="operations">{t("Operations")}</NativeSelectOption>}
          </NativeSelect>
        </div>
        {selected === "local" ? (
          <TaskPanel tasks={tasks} onClearFinishedTasks={() => taskManager.clearFinishedTasks()} />
        ) : (
          isTaskPanelOpen && (
            <TaskHistory
              key={selected + bucket}
              bucket={selected === "operations" ? bucket : undefined}
              onResume={() => setView("local")}
            />
          )
        )}
      </DrawerContent>
    </Drawer>
  )
}
