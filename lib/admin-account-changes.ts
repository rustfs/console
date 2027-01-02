import {
  adminV5,
  type ActivateAccountMfaRequest,
  type ActivateAccountMfaResponse,
  type ChangeAccountPasswordRequest,
  type ChangeAccountPasswordResponse,
  type DisableAccountMfaRequest,
  type DisableAccountMfaResponse,
  type EnrollAccountMfaRequest,
  type EnrollAccountMfaResponse,
  type RegenerateMfaRecoveryCodesRequest,
  type RegenerateMfaRecoveryCodesResponse,
} from "./admin-v5-contract"
import {
  isSubmittableCode,
  looksLikeRecoveryCode,
  looksLikeTotpCode,
  TOTP_CODE_LENGTH,
  type MfaEnrollment,
} from "./mfa"
import { isSecretKeyValid } from "./secret-key"

export const accountWriteMethods = [
  "ChangeAccountPassword",
  "EnrollAccountMfa",
  "ActivateAccountMfa",
  "DisableAccountMfa",
  "RegenerateMfaRecoveryCodes",
] as const satisfies readonly (keyof typeof adminV5)[]

type Method = (typeof accountWriteMethods)[number]
type Send = (route: (typeof adminV5)[Method], options: { body: string }) => Promise<unknown>

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid account change")
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\p{Cs}/u.test(value)
}

function recovery(result: ActivateAccountMfaResponse | RegenerateMfaRecoveryCodesResponse) {
  const { recoveryCodes, generateTime } = result
  check(
    Array.isArray(recoveryCodes) &&
      recoveryCodes.length &&
      recoveryCodes.every((code) => text(code) && looksLikeRecoveryCode(code)) &&
      new Set(recoveryCodes).size === recoveryCodes.length &&
      text(generateTime) &&
      Number.isFinite(Date.parse(generateTime)),
  )
  return { recovery_codes: recoveryCodes, generated_at: generateTime }
}

export function accountChanges(supports: (method: Method) => Promise<boolean>, send: Send) {
  // Only a missing method permits the existing flow. Never share, cache, or replay a one-time response.
  async function post<T>(method: Method, input: object, valid: boolean): Promise<T | undefined> {
    try {
      if (!(await supports(method))) return undefined
      // Starting enrollment issues a one-time secret that only activation can finish.
      if (method === "EnrollAccountMfa" && !(await supports("ActivateAccountMfa"))) return undefined
      const body = JSON.stringify(input)
      check(valid && new TextEncoder().encode(body).length <= 16 * 1024)
      const value = await send(adminV5[method], { body })
      check(value && typeof value === "object" && !Array.isArray(value))
      return value as T
    } catch (error) {
      // Dialogs render the message inline. Do not pass through reflected secrets or JSON parse errors.
      const status = (error as { status?: unknown })?.status
      throw Object.assign(new Error(status === 403 ? "Access Denied" : "Update failed"), {
        status: typeof status === "number" ? status : undefined,
      })
    }
  }

  return {
    async changePassword(currentSecretKey: string, newSecretKey: string) {
      const body: ChangeAccountPasswordRequest = { currentSecretKey, newSecretKey }
      const result = await post<ChangeAccountPasswordResponse>(
        "ChangeAccountPassword",
        body,
        text(currentSecretKey) &&
          text(newSecretKey) &&
          currentSecretKey !== newSecretKey &&
          isSecretKeyValid(newSecretKey),
      )
      if (!result) return undefined
      check(typeof result.sessionsRevoked === "boolean")
      return { sessionsRevoked: result.sessionsRevoked }
    },

    async enrollMfa(proof?: { code: string; current_secret_key: string }): Promise<MfaEnrollment | undefined> {
      const body: EnrollAccountMfaRequest = proof
        ? { currentSecretKey: proof.current_secret_key, code: proof.code }
        : {}
      const result = await post<EnrollAccountMfaResponse>(
        "EnrollAccountMfa",
        body,
        proof === undefined || (text(body.currentSecretKey) && text(body.code) && isSubmittableCode(body.code)),
      )
      if (!result) return undefined
      check(
        text(result.secretBase32) &&
          text(result.otpauthUri) &&
          result.otpauthUri.startsWith("otpauth://totp/") &&
          text(result.qrSvg) &&
          (result.qrUtf8 === undefined || typeof result.qrUtf8 === "string") &&
          text(result.algorithm) &&
          result.digits === TOTP_CODE_LENGTH &&
          Number.isSafeInteger(result.periodSeconds) &&
          result.periodSeconds > 0 &&
          text(result.expireTime) &&
          Number.isFinite(Date.parse(result.expireTime)),
      )
      return {
        secret_base32: result.secretBase32,
        otpauth_uri: result.otpauthUri,
        qr_svg: result.qrSvg,
        qr_utf8: result.qrUtf8 ?? "",
        algorithm: result.algorithm,
        digits: result.digits,
        period_seconds: result.periodSeconds,
        expires_at: result.expireTime,
      }
    },

    async activateMfa(code: string) {
      const body: ActivateAccountMfaRequest = { code }
      const result = await post<ActivateAccountMfaResponse>(
        "ActivateAccountMfa",
        body,
        text(code) && looksLikeTotpCode(code),
      )
      return result && recovery(result)
    },

    async disableMfa(code: string, currentSecretKey: string) {
      const body: DisableAccountMfaRequest = { currentSecretKey, code }
      const result = await post<DisableAccountMfaResponse>(
        "DisableAccountMfa",
        body,
        text(currentSecretKey) && text(code) && isSubmittableCode(code),
      )
      if (!result) return undefined
      check(Object.keys(result).length === 0)
      return true
    },

    async regenerateRecoveryCodes(code: string) {
      const body: RegenerateMfaRecoveryCodesRequest = { code }
      const result = await post<RegenerateMfaRecoveryCodesResponse>(
        "RegenerateMfaRecoveryCodes",
        body,
        text(code) && isSubmittableCode(code),
      )
      return result && recovery(result)
    },
  }
}
