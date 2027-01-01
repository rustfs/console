"use client"

import { useEffect, Suspense, useState, useRef } from "react"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { LoginForm, type LoginMethod, type SecondFactorStep } from "@/components/auth/login-form"
import { AppLoadingShell } from "@/components/app-loading-shell"
import { useAuth } from "@/contexts/auth-context"
import { useMessage } from "@/lib/feedback/message"
import { configManager } from "@/lib/config"
import { InvalidConsoleEndpointError } from "@/lib/console-endpoints"
import { fetchOidcProviders, initiateOidcLogin } from "@/lib/oidc"
import { SessionEndpointUnavailableError } from "@/lib/session-error"
import type { OidcProvider } from "@/types/config"

export default function LoginPage() {
  return (
    <Suspense fallback={<AppLoadingShell />}>
      <LoginPageContent />
    </Suspense>
  )
}

function LoginPageContent() {
  const router = useRouter()
  const message = useMessage()
  const { login, completeLoginWithSecondFactor, isAuthenticated, consumeSessionExpirationNotice } = useAuth()
  const { t } = useTranslation()

  const [method, setMethod] = useState<LoginMethod>("accessKeyAndSecretKey")
  const [accessKeyAndSecretKey, setAccessKeyAndSecretKey] = useState({
    accessKeyId: "",
    secretAccessKey: "",
  })
  const [sts, setSts] = useState({
    accessKeyId: "",
    secretAccessKey: "",
    sessionToken: "",
  })
  const loginPendingRef = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [endpointError, setEndpointError] = useState<InvalidConsoleEndpointError>()
  const [sessionEndpointUnavailable, setSessionEndpointUnavailable] = useState(false)
  const sessionEndpointError = t("Could not reach the management endpoint. Check the address and your connection.")
  const [oidcProviders, setOidcProviders] = useState<OidcProvider[]>([])
  // The pending second-factor exchange. The long-term credentials it needs stay
  // in this component's state for the duration and are never persisted.
  const [pendingMfa, setPendingMfa] = useState<{
    challenge?: string
    credentials: typeof accessKeyAndSecretKey | typeof sts
  } | null>(null)
  const [mfaCode, setMfaCode] = useState("")
  const [mfaError, setMfaError] = useState("")
  const [mfaSubmitting, setMfaSubmitting] = useState(false)

  useEffect(() => {
    if (!isAuthenticated) return
    router.replace("/")
  }, [isAuthenticated, router])

  useEffect(() => {
    if (!isAuthenticated && consumeSessionExpirationNotice()) {
      message.warning(t("Your session has expired. Please log in again."))
    }
  }, [isAuthenticated, consumeSessionExpirationNotice, message, t])

  // Fetch OIDC providers after the first paint path has had a chance to settle.
  useEffect(() => {
    let cancelled = false
    const loadOidcProviders = () => {
      configManager.loadConfig().then(
        (config) => {
          if (cancelled || !config?.serverHost) return
          fetchOidcProviders(config.serverHost).then((providers) => {
            if (!cancelled) setOidcProviders(providers)
          })
        },
        (error: unknown) => {
          if (!cancelled && error instanceof InvalidConsoleEndpointError) setEndpointError(error)
        },
      )
    }

    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: IdleRequestCallback) => number
      cancelIdleCallback?: (handle: number) => void
    }

    if (typeof idleWindow.requestIdleCallback === "function") {
      const idleId = idleWindow.requestIdleCallback(loadOidcProviders)
      return () => {
        cancelled = true
        idleWindow.cancelIdleCallback?.(idleId)
      }
    }

    const timerId = window.setTimeout(loadOidcProviders, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timerId)
    }
  }, [])

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loginPendingRef.current) return
    loginPendingRef.current = true
    setSubmitting(true)

    setSessionEndpointUnavailable(false)

    const credentials = method === "accessKeyAndSecretKey" ? accessKeyAndSecretKey : sts

    try {
      const currentConfig = await configManager.loadConfig()
      const outcome = await login(credentials, currentConfig)

      if (outcome.status === "mfa-required") {
        // Not a failure: the password was accepted and the account simply has a
        // second factor. Saying "login failed" here would send the user to reset
        // a password that is working.
        setPendingMfa({ challenge: outcome.challenge, credentials })
        setMfaCode("")
        setMfaError("")
        return
      }

      message.success(t("Login Success"))
    } catch (error) {
      if (error instanceof InvalidConsoleEndpointError) {
        setEndpointError(error)
      } else if (error instanceof SessionEndpointUnavailableError) {
        setSessionEndpointUnavailable(true)
      } else {
        message.error(t("Login Failed"))
      }
    } finally {
      loginPendingRef.current = false
      setSubmitting(false)
    }
  }

  const handleSecondFactor = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pendingMfa || mfaSubmitting) return

    setMfaSubmitting(true)
    setMfaError("")
    try {
      const currentConfig = await configManager.loadConfig()
      await completeLoginWithSecondFactor(
        pendingMfa.credentials,
        { code: mfaCode, challenge: pendingMfa.challenge },
        currentConfig,
      )
      message.success(t("Login Success"))
    } catch (error) {
      // Inline, next to the input: a toast alone leaves no durable explanation
      // of why the code was refused.
      setMfaError(
        error instanceof InvalidConsoleEndpointError
          ? error.displayMessage(t)
          : error instanceof SessionEndpointUnavailableError
            ? sessionEndpointError
            : (error as Error)?.message || t("Invalid verification code"),
      )
      setMfaCode("")
    } finally {
      setMfaSubmitting(false)
    }
  }

  const secondFactor: SecondFactorStep | undefined = pendingMfa
    ? {
        code: mfaCode,
        setCode: (value) => {
          setMfaCode(value)
          setMfaError("")
        },
        error: mfaError,
        submitting: mfaSubmitting,
        onSubmit: handleSecondFactor,
        onCancel: () => {
          setPendingMfa(null)
          setMfaCode("")
          setMfaError("")
        },
        accountName: pendingMfa.credentials.accessKeyId,
      }
    : undefined

  const handleOidcLogin = async (providerId: string) => {
    if (loginPendingRef.current) return
    loginPendingRef.current = true
    setSubmitting(true)
    try {
      const config = await configManager.loadConfig()
      initiateOidcLogin(config.serverHost, providerId)
    } catch (error) {
      if (error instanceof InvalidConsoleEndpointError) setEndpointError(error)
      else message.error(t("Login Failed"))
    } finally {
      loginPendingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <LoginForm
      method={method}
      setMethod={(value) => {
        setMethod(value)
        setSessionEndpointUnavailable(false)
      }}
      accessKeyAndSecretKey={accessKeyAndSecretKey}
      setAccessKeyAndSecretKey={setAccessKeyAndSecretKey}
      sts={sts}
      setSts={setSts}
      handleLogin={handleLogin}
      exchangeError={
        endpointError?.displayMessage(t) ?? (sessionEndpointUnavailable ? sessionEndpointError : undefined)
      }
      submitting={submitting}
      oidcProviders={oidcProviders}
      onOidcLogin={handleOidcLogin}
      secondFactor={secondFactor}
    />
  )
}
