// This function is inlined at the start of the exported callback. Keep it self-contained.
export function captureOidcFragment() {
  const { pathname, search, hash } = window.location
  if (!hash && !search) return
  const params = new URLSearchParams(search)
  for (const name of [...params.keys()]) {
    if (/^(code|state|accessKey|secretKey|sessionToken|logoutToken|logout_token|id_token|access_token)$/i.test(name)) {
      params.delete(name)
    }
  }
  const query = params.toString()
  window.history.replaceState(window.history.state, "", pathname + (query ? "?" + query : ""))
  if (!hash) return

  let pending = hash
  const clear = () => {
    pending = ""
    delete window.takeRustfsOidcFragment
  }
  Object.defineProperty(window, "takeRustfsOidcFragment", {
    configurable: true,
    value() {
      const fragment = pending
      clear()
      return fragment
    },
  })
  window.addEventListener("pagehide", clear, { once: true })
}
