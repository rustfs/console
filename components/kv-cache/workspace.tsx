"use client"

import { useState, useRef, useEffect } from "react"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import {
  RiDashboardLine,
  RiFocus3Line,
  RiListUnordered,
  RiNodeTree,
  RiSettings4Line,
  RiTerminalBoxLine,
} from "@remixicon/react"
import { CopyButton } from "@/components/copy-button"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { formatDateTime } from "@/lib/functions"
import { type KvClient, type KvPlacement } from "@/lib/kv-cache/client"
import { diagnosisText, type DiagnosisResult } from "@/lib/kv-cache/diagnosis"
import { kvHref, kvTabs, type KvSample, type KvTab } from "@/lib/kv-cache/workspace"
import { useVerification } from "./verification"
import { Diagnosis } from "./diagnosis"
import { Entries } from "./entries"
import { Overview, Nodes } from "./overview"
import { Connect } from "./connect"
import { Settings } from "./settings"

const icons = {
  overview: RiDashboardLine,
  diagnosis: RiFocus3Line,
  entries: RiListUnordered,
  nodes: RiNodeTree,
  connect: RiTerminalBoxLine,
  settings: RiSettings4Line,
}
type Props = {
  bucket: string
  bindingEtag?: string
  client: KvClient
  placement: KvPlacement
  sample?: KvSample
  reload: () => void
  onEntriesDeleted: () => void
  updated: number
  tab: KvTab
  result: DiagnosisResult | null
  onResult: (report: DiagnosisResult | null) => void
  onRemoved: () => void
}
export function Workspace({
  bucket,
  bindingEtag,
  client,
  placement,
  sample,
  reload,
  onEntriesDeleted,
  updated,
  tab,
  result,
  onResult,
  onRemoved,
}: Props) {
  const { t } = useTranslation()
  const router = useRouter()
  const [focusIndex, setFocusIndex] = useState<number | null>(null)
  const [key, setKey] = useState<string | null>(null)
  const [draft, setDraft] = useState(() => diagnosisText(result?.keys ?? []))
  const { verify, confirmation, forget } = useVerification(client, bucket, bindingEtag)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const current = list.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!current || !list.current) return
    const viewport = list.current.getBoundingClientRect()
    const item = current.getBoundingClientRect()
    if (item.left < viewport.left) list.current.scrollLeft += item.left - viewport.left
    else if (item.right > viewport.right) list.current.scrollLeft += item.right - viewport.right
  }, [tab])
  const go = (next: KvTab, options?: { key?: string; index?: number }) => {
    setFocusIndex(options?.index ?? null)
    setKey(options?.key ?? null)
    router.push(kvHref(bucket, next), { scroll: false })
  }
  const inspect = (key: string) => go("entries", { key })
  return (
    <>
      <header className="mb-3 flex flex-wrap items-center justify-between gap-x-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-xl font-semibold break-all">{bucket}</h2>
          <CopyButton iconOnly value={bucket} />
        </div>
        <time className="text-xs text-muted-foreground" dateTime={new Date(updated).toISOString()}>
          {t("kvCache.updated", { time: formatDateTime(updated) })}
        </time>
      </header>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          const value = kvTabs.find((t) => t === next)
          if (value) go(value)
        }}
        className="min-w-0 gap-5"
      >
        <TabsList
          ref={list}
          variant="line"
          aria-label={t("KV cache buckets")}
          className="w-full max-w-full justify-start gap-1 overflow-x-auto border-b p-0 group-data-horizontal/tabs:h-auto"
        >
          {kvTabs.map((name) => {
            const Icon = icons[name]
            return (
              <TabsTrigger
                key={name}
                value={name}
                className="min-h-11 flex-none gap-1.5 px-3 group-data-horizontal/tabs:after:bottom-0 data-active:text-link data-active:after:bg-primary sm:min-h-10 dark:data-active:text-link"
              >
                <Icon aria-hidden />
                {t(`kvCache.tabs.${name}`)}
              </TabsTrigger>
            )
          })}
        </TabsList>
        <TabsContent value="overview">
          <Overview
            bucket={bucket}
            client={client}
            placement={placement}
            sample={sample}
            reload={reload}
            result={result}
            onInspect={inspect}
            go={go}
          />
        </TabsContent>
        {/* Placement and prefix-query share bucket GetObject authorization. The service rechecks every query. */}
        <TabsContent value="diagnosis">
          <Diagnosis
            bucket={bucket}
            client={client}
            draft={draft}
            onDraftChange={setDraft}
            result={result}
            onResult={(value) => {
              setFocusIndex(null)
              onResult(value)
            }}
            focusIndex={focusIndex}
            onInspect={inspect}
            canQuery
            verify={verify}
          />
        </TabsContent>
        <TabsContent value="entries">
          <Entries
            bucket={bucket}
            bindingEtag={bindingEtag}
            client={client}
            initialKey={key}
            verify={verify}
            onDeleted={(keys) => {
              onEntriesDeleted()
              forget(keys)
              if (result?.keys.some((k) => keys.includes(k))) onResult(null)
            }}
            onDiagnose={(keys) => {
              setDraft(diagnosisText(keys))
              go("diagnosis")
            }}
            onConnect={() => go("connect")}
          />
        </TabsContent>
        <TabsContent value="nodes">
          <Nodes placement={placement} />
        </TabsContent>
        <TabsContent value="connect">
          <Connect bucket={bucket} diagnose={() => go("diagnosis")} />
        </TabsContent>
        <TabsContent value="settings">
          <Settings bucket={bucket} client={client} placement={placement} onRemoved={onRemoved} />
        </TabsContent>
      </Tabs>
      {confirmation}
    </>
  )
}
