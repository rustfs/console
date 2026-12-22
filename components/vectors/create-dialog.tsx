"use client"

import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { NativeSelect } from "@/components/ui/native-select"
import { useMessage } from "@/lib/feedback/message"
import type { Encryption, IndexOptions, TextField, VectorClient } from "@/lib/vectors/client"
import { bucketArn, checkName, indexArn, vectorCreationTags, VectorInputError } from "@/lib/vectors/model"
import { FormDialog, useAccess } from "./shared"

export function TextConfig({ value, onChange }: { value: TextField; onChange: (f: TextField) => void }) {
  const { t, i18n } = useTranslation()
  const languages = new Intl.DisplayNames([i18n.resolvedLanguage || "en"], { type: "language" })
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-2 text-sm">
        {t("Metadata key")}
        <Input
          required
          value={value.metadataKey}
          onChange={(e) => onChange({ ...value, metadataKey: e.target.value })}
          placeholder="title"
        />
      </label>
      <label className="grid gap-2 text-sm">
        {t("Language")}
        <NativeSelect
          className="w-full"
          value={value.language}
          onChange={(e) => onChange({ ...value, language: e.target.value })}
        >
          {["en", "fr", "es", "pt", "it", "de", "nl", "zh", "ja", "ko"].map((l) => (
            <option key={l} value={l}>
              {languages.of(l)} ({l})
            </option>
          ))}
        </NativeSelect>
      </label>
    </div>
  )
}

export function CreateDialog({
  client,
  bucket,
  close,
  created,
}: {
  client: VectorClient
  bucket?: string
  close: () => void
  created: (name: string) => void
}) {
  const { t, i18n } = useTranslation()
  const message = useMessage()
  const { can } = useAccess()
  const [name, setName] = useState("")
  const [tagKey, setTagKey] = useState("")
  const [tagValue, setTagValue] = useState("")
  const [dimension, setDimension] = useState("1536")
  const [metric, setMetric] = useState<IndexOptions["distanceMetric"]>("cosine")
  const [enableText, setEnableText] = useState(false)
  const [text, setText] = useState<TextField>({
    metadataKey: "title",
    language: i18n.language.startsWith("zh") ? "zh" : "en",
  })
  const [nonFilterable, setNonFilterable] = useState("")
  const [encryption, setEncryption] = useState<Encryption["sseType"] | "">("")
  const [keyArn, setKeyArn] = useState("")
  const title = bucket ? t("Create index") : t("Create vector bucket")
  return (
    <FormDialog
      title={title}
      submit={title}
      close={close}
      description={
        bucket
          ? t("Vector bucket {name}. Dimension and distance cannot be changed later.", { name: bucket })
          : t("A vector bucket holds indexes and their access policy.")
      }
      onSubmit={async () => {
        checkName(name, bucket ? "index" : "bucket")
        const arn = bucket ? indexArn(bucketArn(client.region, bucket), name) : bucketArn(client.region, name)
        const tags = vectorCreationTags(tagKey, tagValue)
        if (!can(bucket ? "CreateIndex" : "CreateVectorBucket", arn) || (tags && !can("TagResource", arn)))
          throw new VectorInputError("Access Denied")
        const encryptionConfiguration = encryption
          ? { sseType: encryption, kmsKeyArn: encryption === "aws:kms" ? keyArn.trim() : undefined }
          : undefined
        if (bucket) {
          const keys = nonFilterable
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean)
          if (keys.length > 10 || new Set(keys).size !== keys.length)
            throw new VectorInputError("Enter up to 10 distinct metadata keys.")
          await client.call("CreateIndex", {
            vectorBucketName: bucket,
            indexName: name,
            tags,
            dataType: "float32",
            dimension: Number(dimension),
            distanceMetric: metric,
            encryptionConfiguration,
            metadataConfiguration:
              enableText || keys.length
                ? {
                    nonFilterableMetadataKeys: keys.length ? keys : undefined,
                    textSearchConfigurations: enableText ? [text] : undefined,
                  }
                : undefined,
          })
        } else await client.call("CreateVectorBucket", { vectorBucketName: name, encryptionConfiguration, tags })
        message.success(bucket ? t("Index created") : t("Vector bucket created"))
        created(name)
      }}
    >
      <label className="grid gap-2 text-sm">
        {bucket ? t("Index name") : t("Vector bucket name")}
        <Input
          value={name}
          required
          minLength={3}
          maxLength={63}
          onChange={(e) => setName(e.target.value)}
          placeholder={bucket ? "docs-v1" : "knowledge-base"}
        />
        <span className="text-xs text-muted-foreground">
          {bucket
            ? t("3–63 lowercase letters, numbers, hyphens or periods.")
            : t("3–63 lowercase letters, numbers or hyphens.")}
        </span>
      </label>
      {bucket && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-2 text-sm">
              {t("Dimension")} (float32)
              <Input
                type="number"
                required
                min={1}
                max={4096}
                value={dimension}
                onChange={(e) => setDimension(e.target.value)}
              />
            </label>
            <label className="grid gap-2 text-sm">
              {t("Distance metric")}
              <NativeSelect
                className="w-full"
                value={metric}
                onChange={(e) => setMetric(e.target.value as typeof metric)}
              >
                <option>cosine</option>
                <option>euclidean</option>
              </NativeSelect>
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={enableText} onCheckedChange={(v) => setEnableText(v === true)} />
            {t("Enable full-text and hybrid search")}
          </label>
          {enableText && <TextConfig value={text} onChange={setText} />}
          <label className="grid gap-2 text-sm">
            {t("Non-filterable metadata keys")}
            <Input
              value={nonFilterable}
              onChange={(e) => setNonFilterable(e.target.value)}
              placeholder="body, excerpt"
            />
            <span className="text-xs text-muted-foreground">{t("Optional. Separate keys with commas.")}</span>
          </label>
        </>
      )}
      <label className="grid gap-2 text-sm">
        {t("Encryption")}
        <NativeSelect
          className="w-full"
          value={encryption}
          onChange={(e) => setEncryption(e.target.value as typeof encryption)}
        >
          <option value="">{bucket ? t("Inherit from bucket") : t("Default")}</option>
          <option value="AES256">AES256</option>
          <option value="aws:kms">AWS KMS</option>
        </NativeSelect>
      </label>
      {encryption === "aws:kms" && (
        <label className="grid gap-2 text-sm">
          {t("KMS key ARN")}
          <Input required value={keyArn} onChange={(e) => setKeyArn(e.target.value)} />
        </label>
      )}
      {can("TagResource") && (
        <details className="space-y-3">
          <summary className="cursor-pointer text-sm font-medium">{t("Add a tag at creation")}</summary>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-2 text-sm">
              {t("Tag Key")}
              <Input maxLength={128} value={tagKey} onChange={(event) => setTagKey(event.target.value)} />
            </label>
            <label className="grid gap-2 text-sm">
              {t("Tag Value")}
              <Input maxLength={256} value={tagValue} onChange={(event) => setTagValue(event.target.value)} />
            </label>
          </div>
        </details>
      )}
    </FormDialog>
  )
}
