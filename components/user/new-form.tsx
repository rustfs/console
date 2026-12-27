"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiArrowDownSLine, RiCheckLine, RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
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
import { useUsers } from "@/hooks/use-users"
import type { UserCreator } from "@/lib/admin-client"
import { usePolicies } from "@/hooks/use-policies"
import { useGroups } from "@/hooks/use-groups"
import { usePermissions } from "@/hooks/use-permissions"
import { assignUserAccess, type UserAssignments } from "@/lib/user-assignments"
import { cn } from "@/lib/utils"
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
  const [groupUnavailable, setGroupUnavailable] = React.useState(false)
  const [policyUnavailable, setPolicyUnavailable] = React.useState(false)
  const busy = React.useRef(false)
  const { listPolicies, setUserOrGroupPolicy } = usePolicies()
  const { listGroup, updateGroupMembers } = useGroups()

  const [accessKey, setAccessKey] = React.useState("")
  const [secretKey, setSecretKey] = React.useState("")
  const [groups, setGroups] = React.useState<string[]>([])
  const [policies, setPolicies] = React.useState<string[]>([])
  const [groupsList, setGroupsList] = React.useState<{ label: string; value: string }[]>([])
  const [policiesList, setPoliciesList] = React.useState<{ label: string; value: string }[]>([])
  const [groupOpen, setGroupOpen] = React.useState(false)
  const [policyOpen, setPolicyOpen] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState("")
  const [loadVersion, setLoadVersion] = React.useState(0)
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
    setGroupsList([])
    setPoliciesList([])
    setGroupOpen(false)
    setPolicyOpen(false)
    setErrors({ accessKey: "", secretKey: "" })
  }, [open])

  React.useEffect(() => {
    if (!open) return
    let cancelled = false

    // Preserve a native selection if access changes before submit. Never silently create an unassigned user.
    if (creator === "legacy" && !canChooseGroups) setGroups([])
    if (creator === "legacy" && !canChoosePolicies) setPolicies([])
    setGroupsList([])
    setPoliciesList([])
    setLoadError("")
    setLoading(true)

    Promise.allSettled([
      canChooseGroups ? listGroup() : Promise.resolve([]),
      canChoosePolicies ? listPolicies() : Promise.resolve({}),
    ])
      .then(([groupResult, policyResult]) => {
        if (cancelled) return
        const groupFailed = groupResult.status === "rejected" || !Array.isArray(groupResult.value)
        const policyFailed = policyResult.status === "rejected" || !policyResult.value
        setGroupUnavailable(groupFailed)
        setPolicyUnavailable(policyFailed)
        if (!groupFailed) setGroupsList((groupResult.value as string[]).map((g) => ({ label: g, value: g })))
        if (!policyFailed)
          setPoliciesList(Object.keys(policyResult.value as object).map((p) => ({ label: p, value: p })))
        if (groupFailed || policyFailed) setLoadError(t("Some access options could not be loaded."))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [canChooseGroups, canChoosePolicies, creator, listGroup, listPolicies, loadVersion, open, t])

  const toggleGroup = (value: string) => {
    setGroups((prev) => (prev.includes(value) ? prev.filter((g) => g !== value) : [...prev, value]))
  }

  const togglePolicy = (value: string) => {
    setPolicies((prev) => (prev.includes(value) ? prev.filter((p) => p !== value) : [...prev, value]))
  }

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
        aria-busy={!creator || loading || submitting}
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
                    {loading ? (
                      <div
                        className="flex items-center gap-2 border border-dashed p-3 text-sm text-muted-foreground"
                        role="status"
                      >
                        <Spinner className="size-4" />
                        {t("Loading…")}
                      </div>
                    ) : loadError ? (
                      <div className="flex flex-wrap items-center gap-3 border border-dashed p-3" role="alert">
                        <p className="min-w-0 flex-1 text-sm text-destructive">{loadError}</p>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setLoadVersion((current) => current + 1)}
                        >
                          <RiRefreshLine className="size-4" aria-hidden />
                          {t("Refresh")}
                        </Button>
                      </div>
                    ) : null}
                    {canChooseGroups && (
                      <Field>
                        <FieldLabel>{t("Groups")}</FieldLabel>
                        <FieldContent>
                          <Popover open={groupOpen} onOpenChange={setGroupOpen}>
                            <PopoverTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="min-h-10 w-full min-w-0 justify-between gap-2"
                                  aria-label={t("Groups")}
                                  disabled={loading || groupUnavailable || submitting}
                                >
                                  <span className="truncate">
                                    {groups.length ? groups.join(", ") : t("Select Group")}
                                  </span>
                                  <RiArrowDownSLine className="size-4 text-muted-foreground" aria-hidden />
                                </Button>
                              }
                            />
                            <PopoverContent className="w-72 p-0" align="start">
                              <Command>
                                <CommandInput placeholder={t("Search Group")} />
                                <CommandList>
                                  <CommandEmpty>{t("No Data")}</CommandEmpty>
                                  <CommandGroup>
                                    {groupsList.map((option) => (
                                      <CommandItem
                                        key={option.value}
                                        value={option.label}
                                        onSelect={() => toggleGroup(option.value)}
                                      >
                                        <RiCheckLine
                                          className={cn(
                                            "me-2 size-4",
                                            groups.includes(option.value) ? "opacity-100" : "opacity-0",
                                          )}
                                        />
                                        <span>{option.label}</span>
                                      </CommandItem>
                                    ))}
                                  </CommandGroup>
                                </CommandList>
                              </Command>
                            </PopoverContent>
                          </Popover>
                          {groups.length > 0 && (
                            <div className="mt-2 flex min-w-0 flex-wrap gap-2">
                              {groups.map((value) => (
                                <Badge key={value} variant="secondary" className="h-auto max-w-full whitespace-normal">
                                  <span className="min-w-0 break-all">{value}</span>
                                </Badge>
                              ))}
                            </div>
                          )}
                        </FieldContent>
                      </Field>
                    )}
                    {canChoosePolicies && (
                      <Field>
                        <FieldLabel>{t("Policy")}</FieldLabel>
                        <FieldContent>
                          <Popover open={policyOpen} onOpenChange={setPolicyOpen}>
                            <PopoverTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="min-h-10 w-full min-w-0 justify-between gap-2"
                                  aria-label={t("Policy")}
                                  disabled={loading || policyUnavailable || submitting}
                                >
                                  <span className="truncate">
                                    {policies.length ? policies.join(", ") : t("Select user group policies")}
                                  </span>
                                  <RiArrowDownSLine className="size-4 text-muted-foreground" aria-hidden />
                                </Button>
                              }
                            />
                            <PopoverContent className="w-72 p-0" align="start">
                              <Command>
                                <CommandInput placeholder={t("Search Policy")} />
                                <CommandList>
                                  <CommandEmpty>{t("No Data")}</CommandEmpty>
                                  <CommandGroup>
                                    {policiesList.map((option) => (
                                      <CommandItem
                                        key={option.value}
                                        value={option.label}
                                        onSelect={() => togglePolicy(option.value)}
                                      >
                                        <RiCheckLine
                                          className={cn(
                                            "me-2 size-4",
                                            policies.includes(option.value) ? "opacity-100" : "opacity-0",
                                          )}
                                        />
                                        <span>{option.label}</span>
                                      </CommandItem>
                                    ))}
                                  </CommandGroup>
                                </CommandList>
                              </Command>
                            </PopoverContent>
                          </Popover>
                          {policies.length > 0 && (
                            <div className="mt-2 flex min-w-0 flex-wrap gap-2">
                              {policies.map((value) => (
                                <Badge key={value} variant="secondary" className="h-auto max-w-full whitespace-normal">
                                  <span className="min-w-0 break-all">{value}</span>
                                </Badge>
                              ))}
                            </div>
                          )}
                        </FieldContent>
                      </Field>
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
