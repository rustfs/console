#!/usr/bin/env python3
"""Validate the finalized rustfs-console release supply-chain records."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

PACKAGE = "rustfs-console"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--asset-dir", required=True, help="Final release asset directory.")
    parser.add_argument("--version", required=True, help="Release version or tag, e.g. v0.1.51.")
    return parser.parse_args()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_release_asset(path: Path) -> bool:
    name = path.name
    if name.endswith((".sbom.cdx.json", ".provenance.json", ".sha256", ".sha256.sigstore.json", ".sigstore.json")):
        return False
    return name.endswith((".zip", ".tar.gz", ".tgz"))


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def main() -> int:
    args = parse_args()
    asset_dir = Path(args.asset_dir)
    require(asset_dir.is_dir(), f"asset directory does not exist: {asset_dir}")

    sbom_name = f"{PACKAGE}-{args.version}.sbom.cdx.json"
    provenance_name = f"{PACKAGE}-{args.version}.provenance.json"
    sbom_path = asset_dir / sbom_name
    provenance_path = asset_dir / provenance_name
    sums_path = asset_dir / "SHA256SUMS"
    for path in (sbom_path, provenance_path, sums_path):
        require(path.is_file(), f"missing finalized release asset: {path.name}")

    sbom = json.loads(sbom_path.read_text(encoding="utf-8"))
    require(sbom.get("bomFormat") == "CycloneDX", "SBOM bomFormat must be CycloneDX")
    require(sbom.get("specVersion") == "1.6", "SBOM specVersion must be 1.6")
    require(str(sbom.get("serialNumber", "")).startswith("urn:uuid:"), "SBOM serialNumber must be a UUID URN")
    components = sbom.get("components")
    require(isinstance(components, list) and components, "SBOM must contain components")
    for component in components:
        require(component.get("type") and component.get("name") and component.get("version") and component.get("purl"),
                "SBOM component is missing required identity fields")
        require(str(component.get("purl")).startswith("pkg:npm/"), f"unexpected purl: {component.get('purl')}")
    metadata = sbom.get("metadata") or {}
    require((metadata.get("component") or {}).get("name") == PACKAGE, "SBOM metadata component name mismatch")
    properties = {item.get("name"): item.get("value") for item in metadata.get("properties") or []}
    require("not an observed distribution inventory" in str(properties.get("rustfs:sbom:scope") or ""),
            "SBOM scope property is missing")
    require(len(str(properties.get("rustfs:sbom:lockfile-sha256") or "")) == 64, "SBOM lockfile digest is missing")

    provenance = json.loads(provenance_path.read_text(encoding="utf-8"))
    require(provenance.get("_type") == "https://in-toto.io/Statement/v1", "unexpected provenance _type")
    require(provenance.get("predicateType") == "https://slsa.dev/provenance/v1", "unexpected provenance predicateType")
    expected_assets = sorted(
        path for path in asset_dir.rglob("*") if path.is_file() and is_release_asset(path)
    )
    subjects = {item["name"]: item["digest"]["sha256"] for item in provenance.get("subject") or []}
    require(set(subjects) == {path.name for path in expected_assets}, "provenance subjects do not match release assets")
    for path in expected_assets:
        require(subjects[path.name] == sha256_file(path), f"provenance digest mismatch: {path.name}")
    require(any(path.name.endswith(".zip") for path in expected_assets), "console zip is missing from subjects")

    build_definition = provenance.get("predicate", {}).get("buildDefinition", {})
    internal = build_definition.get("internalParameters", {})
    producers = internal.get("producers")
    require(isinstance(producers, list) and producers, "provenance is missing producer build metadata")
    commit = internal.get("sha")
    require(all(producer.get("commit") == commit for producer in producers),
            "producer metadata does not match source commit")
    for producer in producers:
        require(producer.get("run_id") and producer.get("artifact") and producer.get("zip_sha256"),
                "producer metadata is incomplete")

    sums = {}
    for line in sums_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        digest, name = line.split(None, 1)
        sums[name.lstrip("*")] = digest
    covered = {path.name for path in expected_assets} | {sbom_name, provenance_name}
    require(set(sums) == covered, f"SHA256SUMS coverage mismatch: {sorted(set(sums) ^ covered)}")
    for name, digest in sums.items():
        target = next((path for path in expected_assets if path.name == name), asset_dir / name)
        require(sha256_file(target) == digest, f"SHA256SUMS digest mismatch: {name}")

    print(
        f"verified {sbom_name} ({len(components)} components), {provenance_name} "
        f"({len(subjects)} subjects), and SHA256SUMS ({len(sums)} entries)"
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
