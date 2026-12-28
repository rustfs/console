"use client"

import { useTranslation } from "react-i18next"
import { UserSelection, type UserSelectionProps } from "./groups"

export function UserEditPolicies(props: UserSelectionProps) {
  const { t } = useTranslation()
  return (
    <UserSelection
      {...props}
      label={t("Policy")}
      placeholder={t("Select user group policies")}
      searchLabel={t("Search Policy")}
    />
  )
}
