"use client"

import Link from "next/link"
import { useCallback, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { createMrfWorkspace, usePageState } from "@/hooks/use-recovery"
import { useRecoveryActions } from "@/hooks/use-recovery-actions"
import type { RecoveryClient } from "@/lib/recovery"
import type { RecoveryTarget } from "@/lib/recovery-actions"
import { RecoveryDetails } from "./details"
import { RecoveryIntegrity } from "./integrity"
import { RecoveryList, type MrfTarget } from "./list"
import { RecoverySummary } from "./summary"
import { Tracking } from "./tracking"

export function RecoveryManagement({ client }: { client: RecoveryClient }) {
  const { t } = useTranslation()
  useCapabilityChecks([
    { capability: "recovery.mrf" },
    { capability: "recovery.jobs.view" },
    { capability: "recovery.readiness.view" },
  ])
  const { capabilityStatus, retryPermissions, canAccessPath } = usePermissions()
  const permissions = [
    capabilityStatus("recovery.mrf"),
    capabilityStatus("recovery.jobs.view"),
    capabilityStatus("recovery.readiness.view"),
  ]
  const [mrf, jobs, readiness] = permissions.map((value) => value === "allowed")
  const [choice, setChoice] = useState("responsibilities")
  const tab = mrf && (choice === "responsibilities" || !(jobs || readiness)) ? "responsibilities" : "integrity"

  return (
    <Page>
      <PageHeader
        description={t("Inspect recovery records, follow up on actions and check object digests.")}
        actions={
          readiness && canAccessPath("/settings") ? (
            <Link
              className="inline-flex min-h-11 items-center text-sm underline sm:min-h-0"
              href="/settings/#version-check-heading"
              target="_blank"
              rel="noreferrer"
            >
              {t("Version Check")}
            </Link>
          ) : undefined
        }
      >
        <h1 className="text-2xl font-bold">{t("Recovery & Integrity")}</h1>
      </PageHeader>
      {permissions.includes("unavailable") && (
        <Alert>
          <AlertDescription>
            {t("Unable to check permissions. Refresh and try again.")}
            <Button type="button" variant="outline" onClick={retryPermissions}>
              {t("Retry")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {permissions.includes("pending") && !mrf && !jobs && !readiness ? (
        <Skeleton className="h-40" aria-label={t("Loading")} />
      ) : !mrf && !jobs && !readiness ? (
        !permissions.includes("unavailable") && (
          <Alert>
            <AlertDescription>{t("You do not have permission for this recovery operation.")}</AlertDescription>
          </Alert>
        )
      ) : (
        <RecoveryWorkspace
          key={String(mrf)}
          client={client}
          mrf={mrf}
          jobs={jobs}
          readiness={readiness}
          tab={tab}
          setTab={setChoice}
        />
      )}
    </Page>
  )
}

function RecoveryWorkspace({
  client,
  mrf,
  jobs,
  readiness,
  tab,
  setTab,
}: {
  client: RecoveryClient
  mrf: boolean
  jobs: boolean
  readiness: boolean
  tab: string
  setTab: (value: string) => void
}) {
  const { t } = useTranslation()
  const { checkCapability, canAccessPath } = usePermissions()
  const [selected, setSelected] = useState<RecoveryTarget | null>(null)
  const [origin, setOrigin] = useState<RecoveryTarget | null>(null)
  const [active, setActive] = useState(false)
  const opener = useRef<HTMLElement | null>(null)
  const visible = tab === "responsibilities" && mrf
  const pages = useMemo(() => createMrfWorkspace(client, mrf), [client, mrf])
  const summary = usePageState(pages.summary, visible)
  const list = usePageState(active ? pages.active : pages.list, visible)
  const store = useRecoveryActions(client, mrf)
  const inspect = useCallback(
    (target: RecoveryTarget) => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setTab("responsibilities")
      setSelected(target)
    },
    [setTab],
  )
  const openList = useCallback(
    (row: MrfTarget) =>
      inspect({
        ...row,
        responsibilityId: row.responsibility.responsibilityId,
        topology: list.data?.topologyFingerprint,
      }),
    [inspect, list.data],
  )
  const close = () => {
    setSelected(null)
    requestAnimationFrame(() => {
      const key = selected?.nodeId + ":" + selected?.responsibilityId
      const row = Array.from(document.querySelectorAll<HTMLElement>("[data-recovery-target]")).find(
        (element) => element.dataset.recoveryTarget === key && element.getClientRects().length > 0,
      )
      const trigger = opener.current
      const available = trigger?.isConnected && trigger.getClientRects().length && !trigger.matches(":disabled")
      const target = available ? trigger : (row ?? document.getElementById("recovery-list-title"))
      target?.focus()
    })
  }
  const changed = useCallback(() => {
    pages.summary.afterAction()
    pages.active.afterAction()
    pages.list.afterAction()
  }, [pages])
  const canVerify = jobs || readiness
  return (
    <>
      <Tabs value={tab} onValueChange={(value) => setTab(String(value))} className="gap-5">
        <TabsList variant="line" className="h-auto min-h-11 max-w-full flex-wrap justify-start">
          {mrf && (
            <TabsTrigger value="responsibilities" className="min-h-11 px-3">
              {t("Recovery responsibilities")}
            </TabsTrigger>
          )}
          {canVerify && (
            <TabsTrigger value="integrity" className="min-h-11 px-3">
              {t("Independent verification")}
            </TabsTrigger>
          )}
        </TabsList>
        {mrf && (
          <TabsContent keepMounted value="responsibilities" className="min-w-0">
            <div className="flex min-w-0 flex-col gap-6">
              <RecoverySummary summary={summary} />
              <Tracking store={store} endpoint={client.endpoint} onInspect={inspect} />
              <RecoveryList list={list} active={active} onActive={setActive} onInspect={openList} />
            </div>
          </TabsContent>
        )}
        {canVerify && (
          <TabsContent value="integrity" className="min-w-0">
            {origin && (
              <Button
                className="mb-4 min-h-11 sm:min-h-0"
                type="button"
                variant="outline"
                onClick={() => {
                  setTab("responsibilities")
                  setSelected(origin)
                  setOrigin(null)
                  if (summary.invalid || list.invalid) changed()
                }}
              >
                {t("Back to recovery record")}
              </Button>
            )}
            <RecoveryIntegrity
              key={String(jobs)}
              client={client}
              canReadJobs={jobs}
              canReadReadiness={readiness}
              origin={origin?.responsibility}
            />
          </TabsContent>
        )}
      </Tabs>
      {selected && mrf && (
        <RecoveryDetails
          key={selected.nodeId + ":" + selected.responsibilityId}
          client={client}
          target={selected}
          enabled={mrf}
          topology={summary.topology ?? list.topology}
          store={store}
          authorize={() => checkCapability("recovery.mrf")}
          canViewStatus={canAccessPath("/status")}
          onClose={close}
          onChanged={changed}
          onVerify={
            jobs
              ? (target) => {
                  setOrigin(target)
                  setSelected(null)
                  setTab("integrity")
                }
              : undefined
          }
        />
      )}
    </>
  )
}
