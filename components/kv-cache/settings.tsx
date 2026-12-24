"use client"
import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBinLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import { CopyButton } from "@/components/copy-button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { invalidateBucketsCache, useBucket } from "@/hooks/use-bucket"
import { usePermissions } from "@/hooks/use-permissions"
import { useResource } from "@/hooks/use-resource"
import { useAdmin } from "@/contexts/api-context"
import type { BucketPolicyRevision, BucketTagRevision } from "@/lib/admin-bucket-settings"
import { useMessage } from "@/lib/feedback/message"
import { toBucketArn } from "@/lib/permission-resources"
import type { KvClient, KvPlacement } from "@/lib/kv-cache/client"
import { kvErrorCode, removeCacheBucket } from "@/lib/kv-cache/workspace"
import { type CacheTag, readSetting, updateSetting, validPolicy, validTags } from "@/lib/kv-cache/settings"
import { useOperationSignal } from "./use-operation"

type Props = { bucket: string; client: KvClient; placement: KvPlacement; onRemoved: () => void }
type Editor =
  | { kind: "tags"; tags: CacheTag[]; revision?: BucketTagRevision }
  | { kind: "policy"; text: string; revision?: BucketPolicyRevision }
  | { kind: "deletePolicy"; revision?: BucketPolicyRevision }
  | { kind: "deleteEmpty" | "force"; name: string }

function TagFields({ tags, change }: { tags: CacheTag[]; change: (tags: CacheTag[]) => void }) {
  const { t } = useTranslation()
  const patch = (i: number, tag: CacheTag) => change(tags.map((value, index) => (index === i ? tag : value)))
  return (
    <div className="space-y-3">
      {tags.map(({ Key, Value }, index) => (
        <div key={index} className="flex items-end gap-2">
          <label className="grid min-w-0 flex-1 gap-1 text-xs">
            {t("Tag Key")}
            <Input
              required
              maxLength={128}
              value={Key}
              onChange={(e) => patch(index, { Key: e.target.value, Value })}
            />
          </label>
          <label className="grid min-w-0 flex-1 gap-1 text-xs">
            {t("Tag Value")}
            <Input maxLength={256} value={Value} onChange={(e) => patch(index, { Key, Value: e.target.value })} />
          </label>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Delete") + " " + Key}
            onClick={() => change(tags.filter((_, i) => i !== index))}
          >
            <RiDeleteBinLine aria-hidden />
          </Button>
        </div>
      ))}
      {tags.length === 0 && <p className="text-sm">{t("kvCache.noTags")}</p>}
      <Button
        variant="outline"
        type="button"
        size="sm"
        disabled={tags.length >= 50}
        onClick={() => change([...tags, { Key: "", Value: "" }])}
      >
        <RiAddLine aria-hidden />
        {t("Add Tag")}
      </Button>
    </div>
  )
}

export function Settings({ bucket, client, placement, onRemoved }: Props) {
  const { t } = useTranslation()
  const message = useMessage()
  const getSignal = useOperationSignal()
  const { getBucketTagSettings, saveBucketTags, getBucketPolicySettings, saveBucketPolicy } = useAdmin()
  const {
    getBucketSettings,
    getBucketPolicy,
    putBucketPolicy,
    deleteBucketPolicy,
    getBucketTagging,
    putBucketTagging,
    deleteBucketTagging,
  } = useBucket()
  const { canAction, checkAction, fetchUserPolicy } = usePermissions()
  const can = (action: string) => canAction(action, { bucket })
  const allow = (action: string) => checkAction(action, { bucket })
  const readTags = useCallback(
    () =>
      readSetting(
        "tagging",
        async () => {
          const { TagSet } = await getBucketTagging(bucket)
          if (!Array.isArray(TagSet)) throw new Error("Missing tag set")
          return TagSet.map(({ Key, Value }) => {
            if (Key === undefined || Value === undefined) throw new Error("Incomplete tag")
            return { Key, Value }
          })
        },
        [] as CacheTag[],
      ),
    [bucket, getBucketTagging],
  )
  const readPolicy = useCallback(
    () =>
      readSetting(
        "policy",
        async () => {
          const { Policy } = await getBucketPolicy(bucket)
          if (!Policy) throw new Error("Missing policy")
          return Policy
        },
        "",
      ),
    [getBucketPolicy, bucket],
  )
  const loadSettings = useCallback(
    async (signal: AbortSignal) => (await getBucketSettings(bucket, "kv", signal)) ?? null,
    [bucket, getBucketSettings],
  )
  const settings = useResource(loadSettings)
  const projected = settings.data
  const legacy = projected === null
  const [tagResult, setTagResult] = useState<{
    source: typeof projected
    current: Awaited<ReturnType<typeof getBucketTagSettings>>
  }>()
  const currentTags = projected && tagResult?.source === projected ? tagResult.current : undefined
  const tagRevision = currentTags
    ? "revision" in currentTags
      ? currentTags.revision
      : undefined
    : projected?.tagRevision
  const [policyResult, setPolicyResult] = useState<{
    source: typeof projected
    current: Awaited<ReturnType<typeof getBucketPolicySettings>>
  }>()
  const currentPolicy = projected && policyResult?.source === projected ? policyResult.current : undefined
  const policyRevision = currentPolicy
    ? "revision" in currentPolicy
      ? currentPolicy.revision
      : undefined
    : projected?.policyRevision
  const nativeTags = useResource(legacy && can("s3:GetBucketTagging") ? readTags : null)
  const nativePolicy = useResource(legacy && can("s3:GetBucketPolicy") ? readPolicy : null)
  const fieldError = (result?: PromiseSettledResult<unknown>) => {
    const error = settings.error ?? (result?.status === "rejected" ? result.reason : undefined)
    return error?.status === 403 ? undefined : error
  }
  const tags = legacy
    ? nativeTags
    : {
        ...settings,
        error: currentTags
          ? currentTags.state === "UNAVAILABLE"
            ? new Error("Tags unavailable")
            : undefined
          : fieldError(projected?.tags),
        data: currentTags
          ? "revision" in currentTags
            ? currentTags.tags
            : undefined
          : projected?.tags.status === "fulfilled"
            ? (projected.tags.value?.TagSet ?? [])
            : undefined,
      }
  const policy = legacy
    ? nativePolicy
    : {
        ...settings,
        error: currentPolicy
          ? currentPolicy.state === "UNAVAILABLE"
            ? new Error("Policy unavailable")
            : undefined
          : fieldError(projected?.policy),
        data: currentPolicy
          ? "revision" in currentPolicy
            ? currentPolicy.policy
            : undefined
          : projected?.policy.status === "fulfilled"
            ? (projected.policy.value?.Policy ?? "")
            : undefined,
      }
  const canWriteTags = (legacy || Boolean(tagRevision?.bindingEtag)) && can("s3:PutBucketTagging")
  const policyWritable = legacy || Boolean(policyRevision?.bindingEtag)
  const canWritePolicy = policyWritable && can("s3:PutBucketPolicy")
  const canRemovePolicy = policyWritable && can("s3:DeleteBucketPolicy")
  const canRemove = can("s3:DeleteBucket")
  const canForce = can("s3:ForceDeleteBucket")
  const [editor, setEditor] = useState<Editor | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [tagLocked, setTagLocked] = useState(false)
  const [policyLocked, setPolicyLocked] = useState(false)
  const edit = (next: Editor | null) => {
    setEditor(next)
    setError("")
    setTagLocked(false)
    setPolicyLocked(false)
  }
  const destroy = editor?.kind === "force" || editor?.kind === "deleteEmpty"
  const destructive = destroy || editor?.kind === "deletePolicy"
  const title = editor ? t(`kvCache.${editor.kind}`) : ""
  const arn = toBucketArn(bucket)
  async function replaceTags(revision: BucketTagRevision, tags: CacheTag[], signal: AbortSignal) {
    if (!(await allow("s3:PutBucketTagging"))) return "forbidden"
    let reason = "readError"
    try {
      const current = await saveBucketTags(bucket, revision, tags, signal)
      if (signal.aborted) return
      setTagResult({ source: projected, current })
      if (current.state !== "UNAVAILABLE") return "saved"
    } catch (error) {
      if (signal.aborted) return
      const status = (error as { status?: number })?.status
      if (status === 400) throw error
      if (status === 409) reason = "changed"
    }
    setTagLocked(true)
    const current = await getBucketTagSettings(bucket, true, signal).catch(() => ({ state: "UNAVAILABLE" as const }))
    if (!signal.aborted) setTagResult({ source: projected, current })
    return reason
  }

  async function replacePolicy(revision: BucketPolicyRevision, policy: string | null, signal: AbortSignal) {
    if (!(await allow(policy === null ? "s3:DeleteBucketPolicy" : "s3:PutBucketPolicy"))) return "forbidden"
    let reason = "readError"
    try {
      const current = await saveBucketPolicy(bucket, revision, policy, signal)
      if (signal.aborted) return
      setPolicyResult({ source: projected, current })
      if (current.state !== "UNAVAILABLE") return "saved"
    } catch (error) {
      if (signal.aborted) return
      const status = (error as { status?: number })?.status
      if (status === 400) throw error
      if (status === 403) return "forbidden"
      if (status === 409) reason = "changed"
    }
    setPolicyLocked(true)
    const current = await getBucketPolicySettings(bucket, true, signal).catch(() => ({ state: "UNAVAILABLE" as const }))
    if (!signal.aborted) setPolicyResult({ source: projected, current })
    return reason
  }

  async function submit() {
    const signal = getSignal()
    if (!editor || busy || !signal || signal.aborted) return
    setBusy(true)
    setError("")
    try {
      if ("name" in editor) {
        if (!(await removeCacheBucket(client, bucket, editor.kind === "force", editor.name, allow, signal))) {
          setError(t("kvCache.forbidden"))
          return
        }
        invalidateBucketsCache()
        if (!signal.aborted) onRemoved()
        return
      }
      let result
      if (editor.kind === "tags") {
        if (!canWriteTags || tagLocked || legacy === Boolean(editor.revision)) return
        const next = editor.tags
        if (!validTags(next)) {
          setError(t("kvCache.invalidTags"))
          return
        }
        if (!tags.data) {
          setError(t("kvCache.readError"))
          return
        }
        result = editor.revision
          ? await replaceTags(editor.revision, next, signal)
          : await updateSetting(
              client,
              bucket,
              () => allow("s3:PutBucketTagging"),
              tags.data,
              readTags,
              () => (next.length ? putBucketTagging(bucket, { TagSet: next }) : deleteBucketTagging(bucket)),
              signal,
            )
        if (signal.aborted) return
        if (result === "saved" && !editor.revision) tags.reload()
      } else {
        if (policyLocked || legacy === Boolean(editor.revision)) return
        if (editor.kind === "policy" ? !canWritePolicy : !canRemovePolicy) return
        if (editor.kind === "policy" && !validPolicy(editor.text)) {
          setError(t("kvCache.invalidPolicy"))
          return
        }
        if (policy.data === undefined) {
          setError(t("kvCache.readError"))
          return
        }
        result = editor.revision
          ? await replacePolicy(editor.revision, editor.kind === "policy" ? editor.text : null, signal)
          : await updateSetting(
              client,
              bucket,
              () => allow(editor.kind === "policy" ? "s3:PutBucketPolicy" : "s3:DeleteBucketPolicy"),
              policy.data,
              readPolicy,
              () => (editor.kind === "policy" ? putBucketPolicy(bucket, editor.text) : deleteBucketPolicy(bucket)),
              signal,
            )
        if (signal.aborted) return
        if (result === "saved") {
          if (!editor.revision) policy.reload()
          void fetchUserPolicy()
        }
      }
      if (result !== "saved") {
        setError(t(`kvCache.${result}`))
        return
      }
      message.success(t("Save Success"))
      edit(null)
    } catch (e) {
      const code = kvErrorCode(e)
      setError(
        code === "BucketNotEmpty"
          ? t("kvCache.notEmpty")
          : t(destroy ? "kvCache.removeError" : "kvCache.saveFailed", { code }),
      )
    } finally {
      setBusy(false)
    }
  }
  const unavailable = (resource: { error?: unknown; loading: boolean; reload: () => void }) =>
    resource.loading ? (
      <Spinner />
    ) : resource.error ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
        {t("kvCache.readError")}
        <Button size="sm" variant="outline" onClick={resource.reload}>
          {t("Retry")}
        </Button>
      </div>
    ) : (
      <p className="text-muted-foreground">{t("Access denied")}</p>
    )
  return (
    <div className="divide-y text-sm [&>section]:space-y-3 [&>section]:py-5 [&>section:first-child]:pt-0">
      <section>
        <h3 className="font-semibold">{t("kvCache.properties")}</h3>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-5 gap-y-3 [&_dt]:text-muted-foreground">
          <dt>ARN</dt>
          <dd className="flex min-w-0 items-center gap-1">
            <code dir="ltr" className="text-xs break-all">
              {arn}
            </code>
            <CopyButton iconOnly value={arn} />
          </dd>
          <dt>{t("kvCache.engine")}</dt>
          <dd>
            <code>kv-cache</code>
          </dd>
          <dt>{t("kvCache.replicas")}</dt>
          <dd>{placement.replicas}</dd>
        </dl>
        <p className="text-xs leading-relaxed text-muted-foreground">{t("kvCache.createHint")}</p>
        {projected && !canWriteTags && <p className="text-muted-foreground">{t("Read-only settings")}</p>}
      </section>
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">
            {t("kvCache.tags")} {tags.data && <span className="text-muted-foreground">{tags.data.length} / 50</span>}
          </h3>
          {tags.data && canWriteTags && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                edit({
                  kind: "tags",
                  tags: tags.data?.length ? tags.data : [{ Key: "", Value: "" }],
                  revision: tagRevision,
                })
              }
            >
              {tags.data.length ? t("Edit") : t("Add Tag")}
            </Button>
          )}
        </div>
        {tags.data === undefined ? (
          unavailable(tags)
        ) : tags.data.length ? (
          <ul className="space-y-2">
            {tags.data.map((tag) => (
              <li className="font-mono text-xs break-all whitespace-pre-wrap" key={tag.Key}>
                <bdi>{tag.Key}</bdi> = <bdi>{tag.Value}</bdi>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">{t("kvCache.noTags")}</p>
        )}
      </section>
      <section>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="me-auto font-semibold">{t("kvCache.policy")}</h3>
          {policy.data !== undefined && canWritePolicy && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => edit({ kind: "policy", text: policy.data || "", revision: policyRevision })}
            >
              {policy.data ? t("Edit") : t("Create")}
            </Button>
          )}
          {policy.data && canRemovePolicy && (
            <Button
              size="sm"
              variant="destructive"
              onClick={() => edit({ kind: "deletePolicy", revision: policyRevision })}
            >
              {t("Delete")}
            </Button>
          )}
        </div>
        {policy.data === undefined ? (
          unavailable(policy)
        ) : policy.data ? (
          <pre dir="ltr" className="max-h-60 overflow-auto bg-muted/60 p-3 font-mono text-xs">
            {policy.data}
          </pre>
        ) : (
          <p className="text-muted-foreground">{t("kvCache.noPolicy")}</p>
        )}
      </section>
      {canRemove && (
        <section>
          {(["deleteEmpty", "force"] as const).map((kind) =>
            kind === "force" && !canForce ? null : (
              <div key={kind} className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-prose text-sm text-muted-foreground">
                  {t(kind === "force" ? "kvCache.forceHint" : "kvCache.deleteHint")}
                </p>
                <Button variant="destructive" size="sm" onClick={() => edit({ kind, name: "" })}>
                  {t(`kvCache.${kind}`)}
                </Button>
              </div>
            ),
          )}
        </section>
      )}
      {editor && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) edit(null)
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription className="break-all">{bucket}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <form
                id="kv-settings"
                className="space-y-3 text-sm"
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit()
                }}
              >
                <fieldset disabled={busy} className="min-w-0 space-y-3">
                  {editor.kind === "tags" ? (
                    <TagFields
                      tags={editor.tags}
                      change={(tags) => {
                        setEditor({ ...editor, tags })
                        if (!tagLocked) setError("")
                      }}
                    />
                  ) : editor.kind === "policy" || editor.kind === "deletePolicy" ? (
                    <>
                      <p>{t("kvCache.policyHint")}</p>
                      {editor.kind === "policy" ? (
                        <Textarea
                          aria-label={t("kvCache.policy")}
                          className="max-h-80 min-h-48 font-mono"
                          required
                          dir="ltr"
                          value={editor.text}
                          onChange={(e) => {
                            setEditor({ ...editor, text: e.target.value })
                            if (!policyLocked) setError("")
                          }}
                        />
                      ) : (
                        <pre className="max-h-60 overflow-auto text-xs" dir="ltr">
                          {policy.data}
                        </pre>
                      )}
                    </>
                  ) : (
                    <>
                      <p>{t(editor.kind === "force" ? "kvCache.forceHint" : "kvCache.deleteHint")}</p>
                      <label className="grid gap-2 break-all">
                        {t("kvCache.confirmName", { name: bucket })}
                        <Input
                          required
                          value={editor.name}
                          autoComplete="off"
                          dir="ltr"
                          onChange={(e) => edit({ ...editor, name: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                </fieldset>
                {error && (
                  <p role="alert" className="text-destructive">
                    {error}
                  </p>
                )}
              </form>
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => edit(null)}>
                {t("Cancel")}
              </Button>
              <Button
                variant={destructive ? "destructive" : "default"}
                type="submit"
                form="kv-settings"
                disabled={
                  busy ||
                  (editor.kind === "tags" && (!canWriteTags || tagLocked)) ||
                  (editor.kind === "policy" && (!canWritePolicy || policyLocked)) ||
                  (editor.kind === "deletePolicy" && (!canRemovePolicy || policyLocked)) ||
                  ("name" in editor && editor.name !== bucket)
                }
              >
                {busy && <Spinner />}
                {destructive ? title : t("Save")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
