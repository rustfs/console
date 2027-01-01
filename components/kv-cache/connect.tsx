"use client"
import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { RiArrowRightSLine } from "@remixicon/react"
import { CopyButton } from "@/components/copy-button"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useS3Ready } from "@/contexts/s3-context"
import { useResource } from "@/hooks/use-resource"
import { resolveAwsEndpoint } from "@/lib/api-prefix"

const python = `import json
from pathlib import Path

def export_keys(request_keys, path="kv-keys.json"):
    keys = list(request_keys)
    if not all(isinstance(key, str) and key for key in keys):
        raise ValueError("Expected non-empty string keys")
    payload = json.dumps({"keys": keys}, ensure_ascii=False, separators=(",", ":"))
    if not 1 <= len(keys) <= 4096 or len(payload.encode("utf-8")) > 1048576:
        raise ValueError("Query exceeds limits")
    Path(path).write_text(payload, encoding="utf-8")

# Replace this sequence with keys from one inference request.
export_keys(["chat/a/block-1", "chat/a/block-2", "chat/a/block-1"])`

function Snippet({ title, text }: { title: string; text: string }) {
  return (
    <details className="border-t py-4">
      <summary className="cursor-pointer text-sm font-medium">{title}</summary>
      <div className="mt-3 flex min-w-0 items-start bg-muted/50 p-3">
        <pre className="min-w-0 flex-1 overflow-auto p-1 font-mono text-xs leading-6" dir="ltr">
          <code>{text}</code>
        </pre>
        <CopyButton iconOnly value={text} />
      </div>
    </details>
  )
}

export function Connect({ bucket, diagnose }: { bucket: string; diagnose: () => void }) {
  const { t } = useTranslation()
  const { serverHost, endpoint: address, region, runtimeEndpoint } = useS3Ready()
  const get = useCallback(async () => {
    if (!address || !serverHost || !region) throw new Error("Missing S3 endpoint")
    const route = resolveAwsEndpoint(serverHost, address, runtimeEndpoint)
    return { endpoint: route.endpoint.replace(/\/$/, "") + route.prefix, bucket, region }
  }, [serverHost, address, region, runtimeEndpoint, bucket])
  const { data, error, reload } = useResource(get)
  if (error)
    return (
      <div role="alert">
        {t("kvCache.readError")}{" "}
        <Button size="sm" variant="outline" onClick={reload}>
          {t("Retry")}
        </Button>
      </div>
    )
  if (!data) return <Spinner />
  const endpoint = new URL(data.endpoint)
  const body = JSON.stringify({ keys: ["chat/a/block-1", "chat/a/block-2"] })
  const request = `POST ${endpoint.pathname.replace(/\/$/, "")}/${bucket}?x-rustfs-engine-op=prefix-query HTTP/1.1
Host: ${endpoint.host}
Content-Type: application/json
Content-Length: ${new TextEncoder().encode(body).length}
X-Amz-Date: <UTC_TIMESTAMP>
X-Amz-Content-Sha256: <PAYLOAD_SHA256>
Authorization: AWS4-HMAC-SHA256 Credential=<ACCESS_KEY_ID>/<YYYYMMDD>/${data.region}/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=<SIGNATURE>

${body}`
  return (
    <div className="text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{t("kvCache.connectInfo")}</h3>
        <CopyButton value={JSON.stringify(data, null, 2)} />
      </div>
      <dl className="mt-3 mb-5 space-y-2">
        {[
          [t("kvCache.endpoint"), data.endpoint],
          [t("kvCache.name"), bucket],
          [t("kvCache.region"), data.region],
        ].map(([name, value]) => (
          <div className="flex flex-wrap items-center gap-x-3" key={name}>
            <dt className="min-w-32 text-muted-foreground">{name}</dt>
            <dd className="flex min-w-0 items-center gap-1">
              <code dir="ltr" className="text-xs break-all">
                {value}
              </code>
              <CopyButton iconOnly value={value} />
            </dd>
          </div>
        ))}
      </dl>
      <h3 className="border-t py-4 font-semibold">{t("kvCache.permissions")}</h3>
      <dl className="space-y-2">
        {[
          [t("kvCache.clientRead"), "s3:GetObject"],
          [t("kvCache.clientWrite"), "s3:PutObject"],
          [t("kvCache.clientList"), "s3:ListBucket"],
          [t("kvCache.clientDelete"), "s3:DeleteObject"],
        ].map(([label, action]) => (
          <div key={action} className="flex flex-wrap items-center justify-between gap-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd>
              <code dir="ltr" className="text-xs">
                {action}
              </code>
            </dd>
          </div>
        ))}
      </dl>
      <p className="my-4 text-xs leading-relaxed text-muted-foreground">{t("kvCache.sign")}</p>
      <Snippet title={t("kvCache.example")} text={request} />
      <Snippet title={t("kvCache.export")} text={python} />
      <p className="mb-4 text-sm text-muted-foreground">{t("kvCache.exportHint")}</p>
      <Button onClick={diagnose}>
        {t("kvCache.begin")}
        <RiArrowRightSLine aria-hidden className="rtl:rotate-180" />
      </Button>
    </div>
  )
}
