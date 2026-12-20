export const DEFAULT_LOCALE = "en"

export const LOCALE_FILE_MAP = {
  en: "en-US",
  ar: "ar-MA",
  zh: "zh-CN",
  "zh-TW": "zh-TW",
  ja: "ja-JP",
  ko: "ko-KR",
  de: "de-DE",
  fr: "fr-FR",
  es: "es-ES",
  pt: "pt-BR",
  it: "it-IT",
  ru: "ru-RU",
  tr: "tr-TR",
  id: "id-ID",
  vi: "vi-VN",
  sv: "sv-SE",
}

export const LOCALE_CODES = Object.keys(LOCALE_FILE_MAP)
export const RTL_LOCALES = new Set(["ar"])

const LOCALE_ALIASES = {
  ar: "ar",
  arma: "ar",
  de: "de",
  dede: "de",
  en: "en",
  enus: "en",
  es: "es",
  eses: "es",
  fr: "fr",
  frfr: "fr",
  id: "id",
  idid: "id",
  it: "it",
  itit: "it",
  ja: "ja",
  jajp: "ja",
  ko: "ko",
  kokr: "ko",
  pt: "pt",
  ptbr: "pt",
  ru: "ru",
  ruru: "ru",
  sv: "sv",
  svse: "sv",
  tr: "tr",
  trtr: "tr",
  vi: "vi",
  vivn: "vi",
  zh: "zh",
  zhcn: "zh",
  zhhans: "zh",
  zhhant: "zh-TW",
  zhhanthk: "zh-TW",
  zhhanttw: "zh-TW",
  zhhk: "zh-TW",
  zhmo: "zh-TW",
  zhtw: "zh-TW",
}

function isLocale(value) {
  return Object.prototype.hasOwnProperty.call(LOCALE_FILE_MAP, value)
}

export function normalizeLocale(value) {
  if (!value) return DEFAULT_LOCALE

  const normalized = value.trim().replace(/_/g, "-").toLowerCase()
  const compact = normalized.replace(/-/g, "")
  const alias = LOCALE_ALIASES[compact]
  if (alias) return alias

  const language = normalized.split("-")[0]
  return isLocale(language) ? language : DEFAULT_LOCALE
}

export function getLocaleFile(value) {
  return LOCALE_FILE_MAP[normalizeLocale(value)]
}

export function isRtlLocale(value) {
  return RTL_LOCALES.has(normalizeLocale(value))
}
