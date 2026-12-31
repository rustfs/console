# Release supply-chain records

Each `v*` release attaches these records to the GitHub Release:

- `rustfs-console-<tag>.zip` — the built Console bundle.
- `rustfs-console-<tag>.sbom.cdx.json` — CycloneDX 1.6 SBOM of the resolved `pnpm-lock.yaml` project dependencies (development and platform-specific packages included; this is a build-time dependency inventory, not an observed runtime distribution).
- `rustfs-console-<tag>.provenance.json` — unsigned in-toto/SLSA-v1-shaped build provenance statement. Its subjects are the release ZIP digest and the producer build identity captured by the `build-release` job.
- `SHA256SUMS` — SHA-256 over the ZIP, SBOM and provenance files.
- `*.sigstore.json` — keyless Sigstore signatures for `SHA256SUMS`, the SBOM and the provenance, produced with cosign in the `release.yml` workflow.

## Verify

```bash
gh release download v0.1.51 --repo rustfs/console --pattern 'rustfs-console-v0.1.51.*' --pattern 'SHA256SUMS'
sha256sum --check --ignore-missing SHA256SUMS
for f in SHA256SUMS rustfs-console-v0.1.51.sbom.cdx.json rustfs-console-v0.1.51.provenance.json; do
  cosign verify-blob --bundle "$f.sigstore.json" \\
    --certificate-identity "https://github.com/rustfs/console/.github/workflows/release.yml@refs/tags/v0.1.51" \\
    --certificate-oidc-issuer "https://token.actions.githubusercontent.com" "$f"
done
```
