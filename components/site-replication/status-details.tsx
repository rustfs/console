"use client"

import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { SiteOverview, SiteStatusPage } from "@/lib/admin-site-overview"

const types = { all: "All", bucket: "Bucket", policy: "Policy", user: "User", group: "Group" } as const

type Props = {
  overview: SiteOverview
  read: NonNullable<SiteOverview["details"]>
}

export function SiteStatusDetails({ overview, read }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [site, setSite] = useState("")
  const [kind, setKind] = useState<keyof typeof types>("all")
  const [name, setName] = useState("")
  const [pages, setPages] = useState<SiteStatusPage[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const request = useRef(0)
  const peers = overview.sites.filter((peer) => peer.deploymentId !== overview.localDeploymentId)
  const page = pages.at(-1)

  function reset() {
    request.current++
    setPages([])
    setBusy(false)
    setError("")
  }

  async function load(next?: SiteStatusPage["next"]) {
    if (busy) return
    const id = ++request.current
    setBusy(true)
    setError("")
    if (!next) setPages([])
    try {
      const result = await (next ? next() : read({ ...(site && { site }), ...(kind !== "all" && { [kind]: name }) }))
      if (request.current === id) setPages((previous) => (next ? [...previous, result] : [result]))
    } catch {
      if (request.current === id) setError(t("Load Failed"))
    } finally {
      if (request.current === id) setBusy(false)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true)
          void load()
        }}
      >
        {t("View details")}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          setOpen(value)
          if (!value) reset()
        }}
      >
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("Consistency")}</DialogTitle>
            <DialogDescription>{t("Management sync")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-5 overflow-y-auto">
            <form
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault()
                void load()
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="status-site">{t("Site")}</Label>
                <Select
                  value={site ? "site/" + site : "all"}
                  onValueChange={(value) => {
                    if (value) {
                      reset()
                      setSite(value === "all" ? "" : value.slice(5))
                    }
                  }}
                >
                  <SelectTrigger id="status-site" className="w-full">
                    <SelectValue>
                      {peers.find((peer) => peer.deploymentId === site)?.name || site || t("All")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("All")}</SelectItem>
                    {peers.map((peer) => (
                      <SelectItem key={peer.deploymentId} value={"site/" + peer.deploymentId}>
                        {peer.name || peer.deploymentId}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="status-type">{t("Type")}</Label>
                <Select
                  value={kind}
                  onValueChange={(value) => {
                    if (value && Object.hasOwn(types, value)) {
                      reset()
                      setKind(value as keyof typeof types)
                      setName("")
                    }
                  }}
                >
                  <SelectTrigger id="status-type" className="w-full">
                    <SelectValue>{t(types[kind])}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(types).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {t(label)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {kind !== "all" ? (
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="status-name">{t("Name")}</Label>
                  <Input
                    id="status-name"
                    required
                    value={name}
                    onChange={(event) => {
                      reset()
                      setName(event.target.value)
                    }}
                  />
                </div>
              ) : null}
              <Button type="submit" disabled={busy || (kind !== "all" && !name.trim())} className="justify-self-start">
                {t("Search")}
              </Button>
            </form>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {busy ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("Loading")}
              </p>
            ) : null}
            {page ? (
              <div className="space-y-3 text-sm">
                {page.health.issues.map((issue) =>
                  issue.kind === "peer-offline" ? (
                    <p key={issue.deploymentId}>
                      {t("Management sync with {site} is unavailable. Object replication may still be running.", {
                        site:
                          overview.sites.find((peer) => peer.deploymentId === issue.deploymentId)?.name ||
                          issue.deploymentId,
                      })}
                    </p>
                  ) : null,
                )}
                {page.retryStats ? (
                  <p>
                    {t("Configuration deliveries")} ·{" "}
                    {t("{pending} waiting, {failed} failed", {
                      pending: page.retryStats.pending,
                      failed: page.retryStats.failed,
                    })}
                  </p>
                ) : null}
                {page.health.drift?.length === 0 ? <p>{t("No results found")}</p> : null}
                <ul className="space-y-1">
                  {page.health.drift?.map((row) => (
                    <li key={row.entity + ":" + row.name} className="break-all">
                      <span className="text-muted-foreground">
                        {t(row.entity === "ilmExpiryRule" ? "ILM Expiry Rule" : types[row.entity])}
                      </span>{" "}
                      <span className="font-mono">{row.name}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter>
            {pages.length > 1 || page?.next ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || pages.length === 1}
                  onClick={() => {
                    setError("")
                    setPages((previous) => previous.slice(0, -1))
                  }}
                >
                  {t("Previous")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !page?.next}
                  onClick={() => void load(page?.next)}
                >
                  {t("Next")}
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              onClick={() => {
                reset()
                setOpen(false)
              }}
            >
              {t("Close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
