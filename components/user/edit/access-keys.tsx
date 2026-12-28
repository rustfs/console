"use client"

import * as React from "react"
import type { AccountChanges } from "@/lib/admin-service-accounts"
import { RotateSecret } from "@/components/access-keys/rotate-secret"
import dayjs from "dayjs"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line, RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { SearchInput } from "@/components/search-input"
import { DateTimePicker } from "@/components/datetime-picker"
import { DataTable } from "@/components/data-table/data-table"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { UserNotice, type CredentialsData } from "@/components/user/notice"
import { useDataTable } from "@/hooks/use-data-table"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import type { DirectoryQuery } from "@/lib/admin-directory"
import { useUsers } from "@/hooks/use-users"
import { useAccessKeys, useKeyCreation } from "@/hooks/use-access-keys"
import { userKeyCreationCapability } from "@/lib/user-service-account-api"
import { usePermissions } from "@/hooks/use-permissions"
import { usePolicies } from "@/hooks/use-policies"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { makeRandomString } from "@/lib/functions"
import {
  formatServiceAccountExpiration,
  isRegularIamSelfAccount,
  parseServiceAccountExpiration,
  serviceAccountPatch,
  type KeyMetadata,
  serializeServiceAccountExpiration,
} from "@/lib/service-account"
import { cn } from "@/lib/utils"
import { isSecretKeyValid } from "@/lib/secret-key"
import { useTranslation } from "react-i18next"
import type { ColumnDef } from "@tanstack/react-table"

interface UserEditAccessKeysProps {
  userName: string
}

interface AccessKeyRow {
  accessKey: string
  expiration?: string | null
  name?: string
  description?: string
  accountStatus?: string
  impliedPolicy?: boolean
  policy?: unknown
}

interface AccessKeyDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  userName: string
  onSuccess: () => void
  onNotice?: (data: CredentialsData) => void
}

interface EditDialogProps extends AccessKeyDialogProps {
  row: AccessKeyRow | null
}

function formatExpiration(value?: string | null) {
  return formatServiceAccountExpiration(value)
}

function formatPolicy(value: unknown) {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value) as Record<string, unknown>, null, 2)
    } catch {
      return value
    }
  }

  return JSON.stringify(value ?? {}, null, 2)
}

function UserAccessKeysNewDialog({ open, onOpenChange, userName, onSuccess, onNotice }: AccessKeyDialogProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { checkCapability, userInfo } = usePermissions()
  const { createAUserServiceAccount } = useUsers()
  const creation = useKeyCreation(open, userName)
  const { getUserPolicyPreview } = usePolicies()

  const [accessKey, setAccessKey] = React.useState("")
  const [secretKey, setSecretKey] = React.useState("")
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [expiry, setExpiry] = React.useState<string | null>(null)
  const [policy, setPolicy] = React.useState("{}")
  const [impliedPolicy, setImpliedPolicy] = React.useState(true)
  const [submitting, setSubmitting] = React.useState(false)
  const [parentPolicyLoading, setParentPolicyLoading] = React.useState(false)
  const [parentPolicyError, setParentPolicyError] = React.useState("")
  const [parentPolicyVersion, setParentPolicyVersion] = React.useState(0)
  const [formOwner, setFormOwner] = React.useState("")
  const [errors, setErrors] = React.useState({
    accessKey: "",
    secretKey: "",
    name: "",
  })

  const minExpiry = React.useMemo(() => new Date().toISOString(), [])
  const ownerMismatch = open && formOwner !== userName

  React.useEffect(() => {
    if (!open) {
      setFormOwner("")
      setAccessKey("")
      setSecretKey("")
      return
    }
    const targetUser = userName
    setFormOwner(targetUser)

    try {
      setAccessKey(makeRandomString(20))
      setSecretKey(makeRandomString(40))
    } catch {
      setAccessKey("")
      setSecretKey("")
      message.error(t("Failed to generate secure random keys"))
    }

    setName("")
    setDescription("")
    setExpiry(null)
    setPolicy("{}")
    setImpliedPolicy(true)
    setErrors({ accessKey: "", secretKey: "", name: "" })
  }, [message, open, t, userName])

  React.useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const targetUser = userName
    setParentPolicyError("")
    setParentPolicyLoading(true)

    getUserPolicyPreview(targetUser, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        const value = JSON.stringify(result ?? {}, null, 2)
        setPolicy(value)
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        setParentPolicyError((error as Error)?.message || t("Failed to get data"))
      })
      .finally(() => {
        if (!controller.signal.aborted) setParentPolicyLoading(false)
      })

    return () => {
      controller.abort()
    }
  }, [getUserPolicyPreview, open, parentPolicyVersion, t, userName])

  const closeModal = () => {
    onOpenChange(false)
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!submitting || nextOpen) onOpenChange(nextOpen)
  }

  const validate = () => {
    const nextErrors = { accessKey: "", secretKey: "", name: "" }

    if (!creation.issue && !accessKey) {
      nextErrors.accessKey = t("Please enter Access Key")
    } else if (!creation.issue && (accessKey.length < 3 || accessKey.length > 20)) {
      nextErrors.accessKey = t("Access Key length must be between 3 and 20 characters")
    }

    if (!creation.issue && !secretKey) {
      nextErrors.secretKey = t("Please enter Secret Key")
    } else if (!creation.issue && !isSecretKeyValid(secretKey)) {
      nextErrors.secretKey = t("Secret Key must be at least 8 bytes")
    }

    if (!name) {
      nextErrors.name = t("Please enter name")
    }

    setErrors(nextErrors)
    return !nextErrors.accessKey && !nextErrors.secretKey && !nextErrors.name
  }

  const submitForm = async () => {
    if (
      ownerMismatch ||
      creation.disabled ||
      submitting ||
      (!impliedPolicy && (parentPolicyLoading || parentPolicyError))
    )
      return
    if (!validate()) {
      message.error(t("Please fill in the correct format"))
      return
    }

    setSubmitting(true)
    try {
      let customPolicy: string | null = null
      if (!impliedPolicy) {
        try {
          customPolicy = JSON.stringify(JSON.parse(policy || "{}") as Record<string, unknown>)
        } catch {
          message.error(t("Policy format invalid"))
          setSubmitting(false)
          return
        }
      }

      const payload = {
        accessKey,
        secretKey,
        name,
        description,
        policy: customPolicy,
        expiration: expiry ? expiry : "9999-01-01T00:00:00.000Z",
      }

      // Only the mutation can evaluate svc:TargetUser and expiration conditions.
      if (!(await checkCapability(userKeyCreationCapability(userName, userInfo?.account_name)))) {
        message.error(t("Access Denied"))
        return
      }
      const result = (await creation.submit(payload, () =>
        createAUserServiceAccount(userName, payload),
      )) as CredentialsData
      message.success(t("Added successfully"))
      onNotice?.(result)
      closeModal()
      onSuccess()
    } catch {
      message.error(t("Add failed"))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal={submitting}>
      <DialogContent
        className={cn(
          "max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl",
          !impliedPolicy && "sm:max-w-6xl",
        )}
        aria-busy={ownerMismatch || parentPolicyLoading || submitting}
      >
        <DialogHeader>
          <DialogTitle>{t("Create Key")}</DialogTitle>
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void submitForm()
          }}
        >
          <DialogBody className="min-h-0 overflow-y-auto overscroll-contain">
            {ownerMismatch ? (
              <div
                className="flex min-h-72 items-center justify-center gap-2 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner className="size-4" />
                {t("Loading…")}
              </div>
            ) : (
              <div className="flex flex-col gap-4 lg:flex-row">
                <div
                  className={cn(
                    impliedPolicy ? "flex flex-1 flex-col gap-4" : "flex w-full flex-col gap-4 lg:w-72 lg:shrink-0",
                  )}
                >
                  {creation.failed && (
                    <p role="alert" className="text-sm text-destructive">
                      {t("Failed to get data")}
                    </p>
                  )}
                  {creation.canIssue && (
                    <Field orientation="horizontal">
                      <Switch
                        id="create-user-generate"
                        checked={creation.issue}
                        disabled={submitting || creation.disabled}
                        onCheckedChange={creation.setIssue}
                      />
                      <FieldLabel htmlFor="create-user-generate">{t("Generate credentials on the server")}</FieldLabel>
                    </Field>
                  )}
                  {creation.issue ? (
                    <p className="text-sm text-muted-foreground" role="note">
                      {t(
                        creation.submitted && !submitting
                          ? "Check the key list before trying again. If the secret was lost, rotate it."
                          : "The secret key is shown only once. Copy or export it before closing.",
                      )}
                    </p>
                  ) : (
                    <>
                      <Field>
                        <FieldLabel htmlFor="create-user-access-key">{t("Access Key")}</FieldLabel>
                        <FieldContent>
                          <Input
                            id="create-user-access-key"
                            name="create-user-access-key"
                            value={accessKey}
                            onChange={(event) => setAccessKey(event.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                            required
                            disabled={submitting}
                            aria-invalid={Boolean(errors.accessKey)}
                            aria-describedby={errors.accessKey ? "create-user-access-key-error" : undefined}
                          />
                        </FieldContent>
                        <FieldError id="create-user-access-key-error">{errors.accessKey}</FieldError>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="create-user-secret-key">{t("Secret Key")}</FieldLabel>
                        <FieldContent>
                          <Input
                            id="create-user-secret-key"
                            name="create-user-secret-key"
                            type="password"
                            value={secretKey}
                            onChange={(event) => setSecretKey(event.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                            required
                            disabled={submitting}
                            aria-invalid={Boolean(errors.secretKey)}
                            aria-describedby={errors.secretKey ? "create-user-secret-key-error" : undefined}
                          />
                        </FieldContent>
                        <FieldError id="create-user-secret-key-error">{errors.secretKey}</FieldError>
                      </Field>
                    </>
                  )}
                  <Field>
                    <FieldLabel htmlFor="create-user-expiry">{t("Expiry")}</FieldLabel>
                    <FieldContent>
                      <DateTimePicker
                        id="create-user-expiry"
                        value={expiry}
                        onChange={setExpiry}
                        min={minExpiry}
                        placeholder={t("Please select expiry date")}
                        disabled={submitting}
                        aria-describedby="create-user-expiry-description"
                      />
                    </FieldContent>
                    <FieldDescription id="create-user-expiry-description">
                      {t("empty is indicates permanent validity")}
                    </FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="create-user-key-name">{t("Name")}</FieldLabel>
                    <FieldContent>
                      <Input
                        id="create-user-key-name"
                        name="create-user-key-name"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        required
                        disabled={submitting}
                        aria-invalid={Boolean(errors.name)}
                        aria-describedby={errors.name ? "create-user-key-name-error" : undefined}
                      />
                    </FieldContent>
                    <FieldError id="create-user-key-name-error">{errors.name}</FieldError>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="create-user-key-description">{t("Description")}</FieldLabel>
                    <FieldContent>
                      <Textarea
                        id="create-user-key-description"
                        name="create-user-key-description"
                        value={description}
                        onChange={(event) => setDescription(event.target.value)}
                        rows={3}
                        disabled={submitting}
                      />
                    </FieldContent>
                  </Field>

                  <Field orientation="responsive" className="items-start gap-3 border-t pt-5">
                    <FieldLabel htmlFor="create-user-access-key-implied-policy" className="text-sm font-medium">
                      {t("Use main account policy")}
                    </FieldLabel>
                    <FieldContent className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <p className="text-xs text-muted-foreground">
                        {t("Automatically inherit the main account policy when enabled.")}
                      </p>
                      <Switch
                        id="create-user-access-key-implied-policy"
                        checked={impliedPolicy}
                        onCheckedChange={setImpliedPolicy}
                        disabled={parentPolicyLoading || Boolean(parentPolicyError) || submitting}
                      />
                    </FieldContent>
                    {parentPolicyLoading ? (
                      <FieldDescription className="flex items-center gap-2" role="status">
                        <Spinner className="size-3.5" />
                        {t("Loading…")}
                      </FieldDescription>
                    ) : parentPolicyError ? (
                      <div className="flex flex-wrap items-center gap-2" role="alert">
                        <FieldError className="flex-1">{parentPolicyError}</FieldError>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setParentPolicyVersion((current) => current + 1)}
                        >
                          <RiRefreshLine className="size-4" aria-hidden />
                          {t("Refresh")}
                        </Button>
                      </div>
                    ) : null}
                  </Field>
                </div>

                {!impliedPolicy ? (
                  <div className="min-h-[20rem] flex-1 lg:min-h-0">
                    <Field className="h-full">
                      <FieldLabel htmlFor="create-user-policy">{t("Current user policy")}</FieldLabel>
                      <FieldContent className="h-full">
                        <Textarea
                          id="create-user-policy"
                          name="create-user-policy"
                          value={policy}
                          onChange={(event) => setPolicy(event.target.value)}
                          className="min-h-[24rem] font-mono text-xs lg:h-full"
                          spellCheck={false}
                          disabled={parentPolicyLoading || submitting}
                        />
                      </FieldContent>
                    </Field>
                  </div>
                ) : null}
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal} disabled={submitting}>
              {t("Cancel")}
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={
                ownerMismatch ||
                creation.disabled ||
                submitting ||
                (!impliedPolicy && (parentPolicyLoading || Boolean(parentPolicyError)))
              }
            >
              {submitting ? (
                <span className="flex items-center gap-2">
                  <Spinner className="size-4" />
                  {t("Submit")}
                </span>
              ) : (
                t("Submit")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function UserAccessKeysEditDialog({ open, onOpenChange, userName, row, onSuccess }: EditDialogProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { checkAction, canCapability, userInfo } = usePermissions()
  const { getServiceAccount, getManagedServiceAccount, updateServiceAccount } = useAccessKeys()
  const { getPolicyByUserName } = usePolicies()

  const [accessKey, setAccessKey] = React.useState("")
  const [policy, setPolicy] = React.useState("{}")
  const [initialPolicy, setInitialPolicy] = React.useState("{}")
  const [impliedPolicy, setImpliedPolicy] = React.useState(true)
  const [initialImpliedPolicy, setInitialImpliedPolicy] = React.useState(true)
  const [expiry, setExpiry] = React.useState<string | null>(null)
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [status, setStatus] = React.useState<"on" | "off">("on")
  const [submitting, setSubmitting] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState("")
  const [loadVersion, setLoadVersion] = React.useState(0)
  const [editor, setEditor] = React.useState<{ changes: AccountChanges; initial: KeyMetadata }>()
  const [rotating, setRotating] = React.useState(false)
  const [policyError, setPolicyError] = React.useState("")

  const minExpiry = React.useMemo(() => dayjs().toISOString(), [])

  React.useEffect(() => {
    setEditor(undefined)
    setRotating(false)
    if (!open || !row?.accessKey) return
    const controller = new AbortController()
    const targetAccessKey = row.accessKey

    setAccessKey(targetAccessKey)
    setPolicy("{}")
    setInitialPolicy("{}")
    setImpliedPolicy(true)
    setInitialImpliedPolicy(true)
    setExpiry(null)
    setName("")
    setDescription("")
    setStatus("on")
    setPolicyError("")
    setLoadError("")
    setLoading(true)

    const load = async () => {
      const managed = await getManagedServiceAccount(targetAccessKey, userName, controller.signal)
      if (managed) return [managed.account, managed.parentPolicy] as const
      controller.signal.throwIfAborted()
      return Promise.all([getServiceAccount(targetAccessKey, userName), getPolicyByUserName(userName)])
    }
    load()
      .then(([result, parentUserPolicy]) => {
        if (controller.signal.aborted) return
        const response = result as {
          impliedPolicy?: boolean
          policy?: unknown
          expiration?: string
          name?: string
          description?: string
          changes?: AccountChanges
          accountStatus?: string
        }

        const parentPolicyValue = JSON.stringify(parentUserPolicy ?? {}, null, 2)
        const nextImpliedPolicy =
          typeof response.impliedPolicy === "boolean" ? response.impliedPolicy : response.policy == null
        const nextPolicyValue = nextImpliedPolicy ? parentPolicyValue : formatPolicy(response.policy)

        setImpliedPolicy(nextImpliedPolicy)
        setInitialImpliedPolicy(nextImpliedPolicy)
        setPolicy(nextPolicyValue)
        setInitialPolicy(nextPolicyValue)
        setExpiry(parseServiceAccountExpiration(response.expiration))
        if (response.changes)
          setEditor({
            changes: response.changes,
            initial: {
              expiry: parseServiceAccountExpiration(response.expiration),
              name: response.name ?? "",
              description: response.description ?? "",
              status: response.accountStatus ?? "on",
            },
          })
        setName(response.name ?? "")
        setDescription(response.description ?? "")
        setStatus((response.accountStatus as "on" | "off") ?? "on")
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        const reason = (error as Error)?.message || t("Failed to get data")
        setLoadError(reason)
        message.error(reason)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })

    return () => {
      controller.abort()
    }
  }, [
    getManagedServiceAccount,
    getPolicyByUserName,
    getServiceAccount,
    loadVersion,
    message,
    open,
    row?.accessKey,
    t,
    userName,
  ])

  const closeModal = () => {
    onOpenChange(false)
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!submitting || nextOpen) onOpenChange(nextOpen)
  }

  const authorizeEdit = async () => {
    const own = Boolean(userName) && userName === userInfo?.account_name && isRegularIamSelfAccount(userInfo)
    if ((!own || editor) && !(await checkAction("admin:UpdateServiceAccount")))
      throw Object.assign(new Error(t("Access Denied")), { status: 403 })
  }

  const submitForm = async () => {
    if (!accessKey || accessKey !== row?.accessKey || loading || loadError || submitting) return
    setPolicyError("")

    const preserveImpliedPolicy = impliedPolicy && (initialImpliedPolicy || policy === initialPolicy)
    let customPolicy: string | null = null
    if (!impliedPolicy) {
      try {
        const parsed = JSON.parse(policy || "{}") as unknown
        if (typeof parsed !== "object" || parsed === null) {
          setPolicyError(t("Policy must be a valid JSON object"))
          return
        }
        customPolicy = JSON.stringify(parsed)
      } catch {
        setPolicyError(t("Policy format invalid"))
        return
      }
    }

    setSubmitting(true)
    try {
      await authorizeEdit()
      const payload: Record<string, unknown> = {
        newStatus: status,
        newName: name,
        newDescription: description,
        newExpiration: serializeServiceAccountExpiration(expiry),
      }
      if (!preserveImpliedPolicy && !impliedPolicy) {
        payload.newPolicy = customPolicy
      }
      if (editor?.changes.update) {
        const patch = serviceAccountPatch(
          editor.initial,
          { name, description, status, expiry },
          impliedPolicy
            ? initialImpliedPolicy
              ? undefined
              : null
            : initialImpliedPolicy || policy !== initialPolicy
              ? policy
              : undefined,
        )
        if (Object.keys(patch).length) await editor.changes.update(patch)
      } else await updateServiceAccount(accessKey, payload)
      message.success(t("Updated successfully"))
      closeModal()
      onSuccess()
    } catch (error) {
      if (editor?.changes.update) setLoadError(t("Update failed"))
      message.error((error as Error)?.message || t("Update failed"))
    } finally {
      setSubmitting(false)
    }
  }

  const canChange = !editor || canCapability("accessKeys.edit")
  const rotate = canChange ? editor?.changes.rotate : undefined
  if (open && rotating && rotate && accessKey === row?.accessKey)
    return (
      <RotateSecret
        accessKey={accessKey}
        rotate={async (key) => {
          await authorizeEdit()
          await rotate(key)
        }}
        onClose={closeModal}
        onSuccess={onSuccess}
      />
    )

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal={submitting}>
      <DialogContent
        className={cn(
          "max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl",
          !impliedPolicy && "sm:max-w-6xl",
        )}
        aria-busy={loading || submitting}
      >
        <DialogHeader>
          <DialogTitle>{t("Edit Key")}</DialogTitle>
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void submitForm()
          }}
        >
          <DialogBody className="min-h-0 overflow-y-auto overscroll-contain">
            {loading || accessKey !== row?.accessKey ? (
              <div
                className="flex min-h-72 items-center justify-center gap-2 text-sm text-muted-foreground"
                role="status"
              >
                <Spinner className="size-4" />
                {t("Loading…")}
              </div>
            ) : loadError ? (
              <div
                className="flex min-h-72 flex-col items-center justify-center gap-3 border border-dashed p-6 text-center"
                role="alert"
              >
                <p className="max-w-md text-sm text-destructive">{loadError}</p>
                <Button type="button" variant="outline" onClick={() => setLoadVersion((current) => current + 1)}>
                  <RiRefreshLine className="size-4" aria-hidden />
                  {t("Refresh")}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-4 lg:flex-row">
                <div
                  className={cn(
                    impliedPolicy ? "flex flex-1 flex-col gap-4" : "flex w-full flex-col gap-4 lg:w-72 lg:shrink-0",
                  )}
                >
                  <Field>
                    <FieldLabel htmlFor="edit-user-access-key">{t("Access Key")}</FieldLabel>
                    <FieldContent>
                      <Input id="edit-user-access-key" name="edit-user-access-key" value={accessKey} disabled />
                    </FieldContent>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="edit-user-expiry">{t("Expiry")}</FieldLabel>
                    <FieldContent>
                      <DateTimePicker
                        id="edit-user-expiry"
                        value={expiry}
                        onChange={setExpiry}
                        min={minExpiry}
                        disabled={loading || submitting}
                      />
                    </FieldContent>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="edit-user-key-name">{t("Name")}</FieldLabel>
                    <FieldContent>
                      <Input
                        id="edit-user-key-name"
                        name="edit-user-key-name"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={loading || submitting}
                      />
                    </FieldContent>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="edit-user-key-description">{t("Description")}</FieldLabel>
                    <FieldContent>
                      <Textarea
                        id="edit-user-key-description"
                        name="edit-user-key-description"
                        value={description}
                        onChange={(event) => setDescription(event.target.value)}
                        rows={2}
                        disabled={loading || submitting}
                      />
                    </FieldContent>
                  </Field>

                  <Field orientation="responsive" className="items-start gap-3 border-t pt-5">
                    <FieldLabel htmlFor="edit-user-access-key-implied-policy" className="text-sm font-medium">
                      {t("Use main account policy")}
                    </FieldLabel>
                    <FieldContent className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <p className="text-xs text-muted-foreground">
                        {t("Automatically inherit the main account policy when enabled.")}
                      </p>
                      <Switch
                        id="edit-user-access-key-implied-policy"
                        checked={impliedPolicy}
                        onCheckedChange={setImpliedPolicy}
                        disabled={loading || submitting}
                      />
                    </FieldContent>
                  </Field>

                  <Field orientation="responsive">
                    <FieldLabel htmlFor="edit-user-access-key-status" className="text-sm font-medium">
                      {t("Status")}
                    </FieldLabel>
                    <FieldContent className="flex justify-end">
                      <Switch
                        id="edit-user-access-key-status"
                        checked={status === "on"}
                        onCheckedChange={(checked) => setStatus(checked ? "on" : "off")}
                        disabled={loading || submitting}
                      />
                    </FieldContent>
                  </Field>
                </div>

                {!impliedPolicy ? (
                  <div className="min-h-[20rem] flex-1 lg:min-h-0">
                    <Field className="h-full">
                      <FieldLabel htmlFor="edit-user-policy">{t("Current user policy")}</FieldLabel>
                      <FieldContent className="h-full">
                        <Textarea
                          id="edit-user-policy"
                          name="edit-user-policy"
                          value={policy}
                          onChange={(event) => {
                            setPolicy(event.target.value)
                            setPolicyError("")
                          }}
                          className="min-h-[24rem] font-mono text-xs lg:h-full"
                          spellCheck={false}
                          disabled={loading || submitting}
                          aria-invalid={Boolean(policyError)}
                          aria-describedby={policyError ? "edit-user-policy-error" : undefined}
                        />
                      </FieldContent>
                      <FieldError id="edit-user-policy-error">{policyError}</FieldError>
                    </Field>
                  </div>
                ) : null}
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            {rotate && (
              <Button
                type="button"
                variant="outline"
                disabled={loading || submitting || !!loadError}
                onClick={() => setRotating(true)}
              >
                {t("Change Secret Key")}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={closeModal} disabled={submitting}>
              {t("Cancel")}
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={!canChange || loading || submitting || Boolean(loadError) || accessKey !== row?.accessKey}
            >
              {submitting ? (
                <span className="flex items-center gap-2">
                  <Spinner className="size-4" />
                  {t("Submit")}
                </span>
              ) : (
                t("Submit")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function UserEditAccessKeys({ userName }: UserEditAccessKeysProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { canCapability, mayCapability, canAction, userInfo, checkAction, isOwner } = usePermissions()
  const { listUserServiceAccounts, deleteServiceAccount, prepareServiceAccountDeletion } = useAccessKeys()

  const isSelf = Boolean(userName) && userName === userInfo?.account_name && isRegularIamSelfAccount(userInfo)
  const canList = userName === userInfo?.account_name || canAction("admin:ListServiceAccounts")
  const canCreateAccessKey = mayCapability(userKeyCreationCapability(userName, userInfo?.account_name))
  // A grant to create on behalf of another user does not allow editing their credentials.
  const canEditAccessKey =
    isSelf || ((isOwner || userInfo?.account_name === userName) && canCapability("accessKeys.edit"))
  const canDeleteAccessKey = isSelf || canCapability("accessKeys.delete")

  const [searchTerm, setSearchTerm] = React.useState("")
  const read = React.useCallback(
    (query: DirectoryQuery, request: AbortSignal) => listUserServiceAccounts(userName, query, request),
    [listUserServiceAccounts, userName],
  )
  const page = useDirectoryPage(read, { enabled: Boolean(userName) && canList, search: searchTerm })
  const { rows, error, pending, refresh, server } = page
  const [newDialogOpen, setNewDialogOpen] = React.useState(false)
  const [editDialogOpen, setEditDialogOpen] = React.useState(false)
  const [editRow, setEditRow] = React.useState<AccessKeyRow | null>(null)
  const [noticeOpen, setNoticeOpen] = React.useState(false)
  const [noticeData, setNoticeData] = React.useState<CredentialsData | null>(null)
  const deleteScopeRef = React.useRef<AbortSignal | null>(null)

  React.useEffect(() => {
    const scope = new AbortController()
    deleteScopeRef.current = scope.signal
    setSearchTerm("")
    setNewDialogOpen(false)
    setEditDialogOpen(false)
    setEditRow(null)
    setNoticeOpen(false)
    setNoticeData(null)
    return () => scope.abort()
  }, [userName])

  const filteredData = React.useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    if (server || !term) return rows
    return rows.filter((row) => row.accessKey.toLowerCase().includes(term))
  }, [rows, searchTerm, server])

  const handleDelete = React.useCallback(
    async (row: AccessKeyRow) => {
      const scope = deleteScopeRef.current
      if (!scope) return
      let remove
      try {
        remove = await prepareServiceAccountDeletion([row.accessKey], userName, scope)
      } catch {
        if (!scope.aborted) message.error(t("Failed to get data"))
        return
      }
      if (scope.aborted) return
      dialog.error({
        title: t("Warning"),
        content: row.accessKey + ": " + t("Are you sure you want to delete this key?"),
        positiveText: t("Confirm"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          if (scope.aborted) return
          try {
            const allowed = isSelf || (await checkAction("admin:RemoveServiceAccount"))
            if (scope.aborted) return
            if (!allowed) throw new Error(t("Access Denied"))
            if (remove) await remove()
            else await deleteServiceAccount(row.accessKey)
            if (scope.aborted) return
            message.success(t("Delete Success"))
            refresh()
          } catch (error) {
            if (scope.aborted) return
            message.error((error as Error)?.message || t("Delete Failed"))
          }
        },
      })
    },
    [checkAction, deleteServiceAccount, prepareServiceAccountDeletion, dialog, isSelf, message, refresh, t, userName],
  )

  const columns = React.useMemo<ColumnDef<AccessKeyRow>[]>(
    () => [
      {
        accessorKey: "accessKey",
        header: () => t("Access Key"),
        cell: ({ row }) => <span className="font-mono text-sm">{row.original.accessKey}</span>,
      },
      {
        accessorKey: "expiration",
        header: () => t("Expiration"),
        cell: ({ row }) => formatExpiration(row.original.expiration),
      },
      {
        accessorKey: "accountStatus",
        header: () => t("Status"),
        cell: ({ row }) => (
          <Badge variant={row.original.accountStatus === "on" ? "secondary" : "destructive"}>
            {row.original.accountStatus === "on" ? t("Available") : t("Disabled")}
          </Badge>
        ),
      },
      {
        accessorKey: "name",
        header: () => t("Name"),
        cell: ({ row }) => <span>{row.original.name || "-"}</span>,
      },
      {
        accessorKey: "description",
        header: () => t("Description"),
        cell: ({ row }) => <span>{row.original.description || "-"}</span>,
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        enableHiding: false,
        meta: { width: 180 },
        cell: ({ row }) => (
          <div className="flex justify-center gap-2">
            {canEditAccessKey ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setEditRow(row.original)
                  setEditDialogOpen(true)
                }}
              >
                <RiEdit2Line className="size-4" aria-hidden />
                <span>{t("Edit")}</span>
              </Button>
            ) : null}
            {canDeleteAccessKey ? (
              <Button type="button" variant="outline" size="sm" onClick={() => handleDelete(row.original)}>
                <RiDeleteBin5Line className="size-4" aria-hidden />
                <span>{t("Delete")}</span>
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    [canDeleteAccessKey, canEditAccessKey, handleDelete, t],
  )

  const { table } = useDataTable<AccessKeyRow>({
    data: filteredData,
    columns: server ? columns.map((column) => ({ ...column, enableSorting: false })) : columns,
    getRowId: (row) => row.accessKey,
    disablePagination: true,
  })

  const handleNotice = React.useCallback((result: CredentialsData) => {
    setNoticeData(result)
    setNoticeOpen(true)
  }, [])

  const handleNoticeClose = React.useCallback(() => {
    setNoticeData(null)
    refresh()
  }, [refresh])

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {canList && (
          <SearchInput
            value={searchTerm}
            onChange={setSearchTerm}
            placeholder={t("Search Access Key")}
            clearable
            className="w-full sm:max-w-xs"
          />
        )}
        {canCreateAccessKey ? (
          <Button type="button" variant="outline" onClick={() => setNewDialogOpen(true)}>
            <RiAddLine className="size-4" aria-hidden />
            <span>{t("Add Access Key")}</span>
          </Button>
        ) : null}
      </div>

      {canList && server && <CursorPagination {...page} />}

      {!canList ? null : error ? (
        <div
          className="flex flex-col items-center justify-center gap-3 border border-dashed p-6 text-center"
          role="alert"
        >
          <p className="max-w-md text-sm text-destructive">{t("Get Data Failed")}</p>
          <Button type="button" variant="outline" onClick={refresh}>
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Refresh")}
          </Button>
        </div>
      ) : (
        <DataTable
          table={table}
          caption={t("Access Keys")}
          isLoading={pending}
          emptyTitle={searchTerm.trim() ? t("No results found") : t("No Access Keys")}
          emptyDescription={
            searchTerm.trim() ? t("Try adjusting your search terms") : t("Create a new access key to get started.")
          }
          tableClass="min-w-full"
        />
      )}

      <UserAccessKeysNewDialog
        open={newDialogOpen}
        onOpenChange={setNewDialogOpen}
        userName={userName}
        onSuccess={refresh}
        onNotice={handleNotice}
      />

      <UserAccessKeysEditDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        userName={userName}
        row={editRow}
        onSuccess={refresh}
      />

      <UserNotice
        open={noticeOpen}
        onOpenChange={setNoticeOpen}
        data={noticeData}
        onClose={handleNoticeClose}
        title={t("New access key has been created")}
      />
    </div>
  )
}
