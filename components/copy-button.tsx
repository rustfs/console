"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiFileCopyLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { copyToClipboard } from "@/lib/clipboard"
import { useMessage } from "@/lib/feedback/message"

export function CopyButton({
  value = "",
  iconOnly = false,
  label,
}: {
  value?: string
  iconOnly?: boolean
  label?: string
}) {
  const { t } = useTranslation()
  const message = useMessage()
  const resolvedLabel = label ?? t("Copy")

  const handleCopy = async (e: React.MouseEvent) => {
    // 阻止事件冒泡，防止在表格或卡片中使用时触发父级点击事件
    e.stopPropagation()

    if (!value) return

    try {
      await copyToClipboard(value)
      message.success(t("Copy Success"))
    } catch {
      message.error(t("Copy Failed"))
    }
  }

  return (
    <Button
      type="button"
      variant={iconOnly ? "ghost" : "default"}
      size={iconOnly ? "icon-sm" : "default"}
      className={iconOnly ? "shrink-0 max-sm:min-h-11 max-sm:min-w-11" : undefined}
      title={resolvedLabel}
      onClick={handleCopy}
    >
      {iconOnly ? (
        <>
          <RiFileCopyLine className="size-4" aria-hidden />
          <span className="sr-only">{resolvedLabel}</span>
        </>
      ) : (
        resolvedLabel
      )}
    </Button>
  )
}
