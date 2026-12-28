import fs from "node:fs"
import path from "node:path"
import { captureOidcFragment } from "../lib/oidc-callback.js"

const OUT_DIR = path.resolve(process.cwd(), "out")
const basePathRaw = process.env.NEXT_PUBLIC_BASE_PATH ?? "/rustfs/console"

function normalizeBasePath(input) {
  const value = String(input || "").trim()
  if (!value || value === "/") return ""
  return value.replace(/^\/+/, "").replace(/\/+$/, "")
}

// Only the OIDC return document delays its exported assets. Keep the original
// URLs and script attributes, including CSP and integrity metadata.
function activateCallbackAssets() {
  if (window.location.hash) return
  for (const link of document.querySelectorAll("link[data-oidc-href]")) {
    link.setAttribute("href", link.dataset.oidcHref)
    delete link.dataset.oidcHref
  }
  for (const original of document.querySelectorAll("script[data-oidc-src]")) {
    const script = document.createElement("script")
    for (const { name, value } of original.attributes) {
      if (name !== "data-oidc-src") script.setAttribute(name, value)
    }
    script.src = original.dataset.oidcSrc
    original.replaceWith(script)
  }
}

function main() {
  const callback = path.join(OUT_DIR, "auth", "oidc-callback", "index.html")
  if (fs.existsSync(callback)) {
    const html = fs.readFileSync(callback, "utf8")
    if (!html.includes("<head>") || !html.includes("</body>")) throw new Error("Unexpected OIDC callback export")
    // Preload scanners can fetch assets before the parser executes the first script.
    const bootstrap = `<meta name="referrer" content="no-referrer"><script>(${captureOidcFragment.toString()})()</script>`
    if (!html.includes(bootstrap)) {
      const deferred = html
        .replace(/(<link\b[^>]*?\s)href=/g, "$1data-oidc-href=")
        .replace(/(<script\b[^>]*?\s)src=/g, "$1data-oidc-src=")
        .replace("<head>", () => "<head>" + bootstrap)
        .replace("</body>", () => `<script>(${activateCallbackAssets.toString()})()</script></body>`)
      fs.writeFileSync(callback, deferred)
    }
  }

  const basePath = normalizeBasePath(basePathRaw)
  if (!basePath) {
    console.log("[prepare-static-basepath] skipped: empty basePath")
    return
  }

  if (!fs.existsSync(OUT_DIR)) {
    console.log("[prepare-static-basepath] skipped: out directory not found")
    return
  }

  const targetDir = path.join(OUT_DIR, basePath)
  const firstSegment = basePath.split("/")[0]

  fs.rmSync(targetDir, { recursive: true, force: true })
  fs.mkdirSync(targetDir, { recursive: true })

  for (const entry of fs.readdirSync(OUT_DIR)) {
    if (entry === firstSegment) continue
    fs.cpSync(path.join(OUT_DIR, entry), path.join(targetDir, entry), {
      recursive: true,
      force: true,
      errorOnExist: false,
    })
  }

  console.log(`[prepare-static-basepath] prepared ${targetDir}`)
}

main()
