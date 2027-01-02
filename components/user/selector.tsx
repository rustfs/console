"use client"

import { useTranslation } from "react-i18next"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryOptions } from "@/hooks/use-directory-options"
import { UserSelection } from "./edit/groups"

interface UserSelectorProps {
  value: string[]
  onChange: (value: string[]) => void
  label?: string
  placeholder?: string
  disabled?: boolean
  autoLoad?: boolean
  isDisabled?: (name: string) => boolean
  knownUsers?: string[]
}

export function UserSelector({
  value,
  onChange,
  label,
  placeholder,
  disabled = false,
  autoLoad = true,
  isDisabled,
  knownUsers,
}: UserSelectorProps) {
  const { t } = useTranslation()
  const admin = useAdmin()
  const users = useDirectoryOptions(admin.listUsers, { enabled: autoLoad && !disabled, known: knownUsers })
  return (
    <UserSelection
      {...users}
      label={label ?? t("Users")}
      placeholder={placeholder ?? t("Select user group members")}
      searchLabel={t("Search User")}
      value={value}
      onChange={onChange}
      disabled={disabled}
      isDisabled={isDisabled}
      showSelection={false}
    />
  )
}
