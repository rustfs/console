"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import {
  Dialog,
  DialogBody,
  DialogSection,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useMessage } from "@/lib/feedback/message"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryOptions } from "@/hooks/use-directory-options"
import { UserEditGroups } from "./edit/groups"
import { UserEditPolicies } from "./edit/policies"
import { useUsers } from "@/hooks/use-users"
import type { UserCreator } from "@/lib/admin-client"
import { usePolicies } from "@/hooks/use-policies"
import { useGroups } from "@/hooks/use-groups"
import { usePermissions } from "@/hooks/use-permissions"
import { assignUserAccess, type UserAssignments } from "@/lib/user-assignments"
import { isSecretKeyValid } from "@/lib/secret-key"

interface UserNewFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
}

const USERNAME_MIN_LENGTH = 3
const USERNAME_MAX_LENGTH = 128

export function UserNewForm({ open, onOpenChange, onSuccess }: UserNewFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { createUser, getUserCreator } = useUsers()
  const { canAction, checkAction } = usePermissions()
  const [creator, setCreator] = React.useState<UserCreator | "legacy" | "failed">()
  const canAssign = creator === "legacy" || (typeof creator === "object" && creator.initialAccess)
  const canChooseGroups = open && canAssign && canAction("admin:AddUserToGroup") && canAction("admin:ListGroups")
  const canChoosePolicies =
    open && canAssign && canAction("admin:AttachUserOrGroupPolicy") && canAction("admin:ListUserPolicies")
  const [pending, setPending] = React.useState<UserAssignments | null>(null)
  const admin = useAdmin()
  const groupOptions = useDirectoryOptions(admin.listGroups, { enabled: canChooseGroups && !pending })
  const policyOptions = useDirectoryOptions(admin.listPolicies, { enabled: canChoosePolicies && !pending })
  const busy = React.useRef(false)
  const { setUserOrGroupPolicy } = usePolicies()
  const { updateGroupMembers } = useGroups()

  const [accessKey, setAccessKey] = React.useState("")
  const [secretKey, setSecretKey] = React.useState("")
  const [groups, setGroups] = React.useState<string[]>([])
  const [policies, setPolicies] = React.useState<string[]>([])
  const [submitting, setSubmitting] = React.useState(false)
  const [errors, setErrors] = React.useState({ accessKey: "", secretKey: "" })

  React.useEffect(() => {
    setCreator(undefined)
    if (!open) return
    let cancelled = false
    Promise.resolve(getUserCreator?.()).then(
      (value) => {
        if (!cancelled) setCreator(value ?? "legacy")
      },
      () => {
        if (!cancelled) setCreator("failed")
      },
    )
    return () => {
      cancelled = true
    }
  }, [open, getUserCreator])

  React.useEffect(() => {
    if (!open) return

    setPending(null)
    setAccessKey("")
    setSecretKey("")
    setGroups([])
    setPolicies([])
    setErrors({ accessKey: "", secretKey: "" })
  }, [open])

  React.useEffect(() => {
    if (!open) return
    // A lost native assignment permission must block creation, never silently drop a selection.
    if (creator === "legacy" && !canChooseGroups) setGroups([])
    if (creator === "legacy" && !canChoosePolicies) setPolicies([])
  }, [canChooseGroups, canChoosePolicies, creator, open])

  const closeModal = () => onOpenChange(false)
  const handleOpenChange = (nextOpen: boolean) => {
    if (!submitting || nextOpen) onOpenChange(nextOpen)
  }

  const validate = () => {
    const newErrors = { accessKey: "", secretKey: "" }
    if (!accessKey.trim()) {
      newErrors.accessKey = t("Please enter username")
    } else if (accessKey.trim().length < USERNAME_MIN_LENGTH || accessKey.trim().length > USERNAME_MAX_LENGTH) {
      newErrors.accessKey = t("username length cannot be less than 3 characters and greater than 128 characters")
    }
    if (!secretKey.trim()) {
      newErrors.secretKey = t("Please enter password")
    } else if (!isSecretKeyValid(secretKey)) {
      newErrors.secretKey = t("Password must be at least 8 bytes")
    }
    setErrors(newErrors)
    return !newErrors.accessKey && !newErrors.secretKey
  }

  const submitForm = async () => {
    if (busy.current || !creator || creator === "failed") return
    if (!pending && !validate()) {
      message.error(t("Please fill in the correct format"))
      return
    }
    const name = accessKey.trim()
    busy.current = true
    setSubmitting(true)
    try {
      if (!pending) {
        if (!(await checkAction("admin:CreateUser"))) {
          message.error(t("Access Denied"))
          return
        }
        if (creator !== "legacy") {
          if (
            (groups.length && (!canChooseGroups || !(await checkAction("admin:AddUserToGroup")))) ||
            (policies.length && (!canChoosePolicies || !(await checkAction("admin:AttachUserOrGroupPolicy"))))
          ) {
            message.error(t("Access Denied"))
            return
          }
          await creator.create(name, secretKey, groups.length || policies.length ? { groups, policies } : undefined)
          setSecretKey("")
          message.success(t("Add Success"))
          closeModal()
          onSuccess()
          return
        }
        await createUser({ accessKey: name, secretKey, status: "enabled" }, { suppress403Redirect: true })
        setSecretKey("")
      }
      const remaining = await assignUserAccess(
        pending ?? { policies: canChoosePolicies ? policies : [], groups: canChooseGroups ? groups : [] },
        async (policyName) => {
          if (!(await checkAction("admin:AttachUserOrGroupPolicy"))) throw new Error("Access denied")
          await setUserOrGroupPolicy({ policyName, userOrGroup: name, isGroup: false })
        },
        async (group) => {
          if (!(await checkAction("admin:AddUserToGroup"))) throw new Error("Access denied")
          await updateGroupMembers({ group, members: [name], isRemove: false, groupStatus: "enabled" })
        },
      )
      if (remaining.policies.length || remaining.groups.length) {
        setPending(remaining)
        if (!pending) onSuccess()
        return
      }
      message.success(t("Add Success"))
      closeModal()
      onSuccess()
    } catch {
      if (creator !== "legacy") {
        setSecretKey("")
        setCreator("failed")
      }
      message.error(t("Add Failed"))
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent
        className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl"
        aria-busy={!creator || submitting}
      >
        <DialogHeader>
          <DialogTitle>{t("Create User")}</DialogTitle>
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void submitForm()
          }}
        >
          <DialogBody className="min-h-0 space-y-6 overflow-y-auto overscroll-contain">
            {pending ? (
              <section role="alert" className="space-y-3 text-sm">
                <h3 className="font-medium">{t("User created. Retry only the failed assignments.")}</h3>
                <p className="break-all">{accessKey.trim()}</p>
                {pending.policies.length > 0 && (
                  <p className="break-all">
                    {t("Policies")} · {pending.policies.join(", ")}
                  </p>
                )}
                {pending.groups.length > 0 && (
                  <p className="break-all">
                    {t("Groups")} · {pending.groups.join(", ")}
                  </p>
                )}
              </section>
            ) : (
              <>
                <DialogSection title={t("Credentials")}>
                  <div className="grid gap-4 md:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="new-user-access-key">{t("User Name")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="new-user-access-key"
                          name="new-user-access-key"
                          value={accessKey}
                          onChange={(e) => setAccessKey(e.target.value)}
                          minLength={USERNAME_MIN_LENGTH}
                          maxLength={USERNAME_MAX_LENGTH}
                          autoComplete="off"
                          spellCheck={false}
                          required
                          disabled={submitting}
                          aria-invalid={Boolean(errors.accessKey)}
                          aria-describedby={errors.accessKey ? "new-user-access-key-error" : undefined}
                        />
                      </FieldContent>
                      <FieldError id="new-user-access-key-error">{errors.accessKey}</FieldError>
                    </Field>

                    <Field>
                      <FieldLabel htmlFor="new-user-password">{t("Password")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="new-user-password"
                          name="new-user-password"
                          value={secretKey}
                          onChange={(e) => setSecretKey(e.target.value)}
                          type="password"
                          autoComplete="new-password"
                          spellCheck={false}
                          required
                          disabled={submitting}
                          aria-invalid={Boolean(errors.secretKey)}
                          aria-describedby={errors.secretKey ? "new-user-password-error" : undefined}
                        />
                      </FieldContent>
                      <FieldError id="new-user-password-error">{errors.secretKey}</FieldError>
                    </Field>
                  </div>
                </DialogSection>
                {creator === "failed" && (
                  <p role="alert" className="text-sm text-destructive">
                    {t("Add Failed")}
                  </p>
                )}
                {typeof creator === "object" && !creator.initialAccess && (
                  <p className="text-sm text-muted-foreground">
                    {t("Assign groups and policies after creating this user.")}
                  </p>
                )}
                {(canChooseGroups || canChoosePolicies) && (
                  <DialogSection title={t("Access Control")}>
                    {canChooseGroups && (
                      <UserEditGroups {...groupOptions} value={groups} onChange={setGroups} disabled={submitting} />
                    )}
                    {canChoosePolicies && (
                      <UserEditPolicies
                        {...policyOptions}
                        value={policies}
                        onChange={setPolicies}
                        disabled={submitting}
                      />
                    )}
                  </DialogSection>
                )}
              </>
            )}
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal} disabled={submitting}>
              {pending ? t("Close") : t("Cancel")}
            </Button>
            <Button type="submit" variant="default" disabled={submitting || !creator || creator === "failed"}>
              {submitting ? (
                <span className="flex items-center gap-2">
                  <Spinner className="size-4" />
                  {t("Submit")}
                </span>
              ) : pending ? (
                t("Retry")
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
