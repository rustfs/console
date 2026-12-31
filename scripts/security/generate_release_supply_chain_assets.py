#!/usr/bin/env python3
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys
import uuid
from pathlib import Path

import yaml

PACKAGE = "rustfs-console"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate release SBOM and provenance files for rustfs-console assets.",
    )
    parser.add_argument("--asset-dir", required=True, help="Directory containing release assets.")
    parser.add_argument("--version", required=True, help="Release version or tag, e.g. v0.1.51.")
    parser.add_argument("--tag", default="", help="Release tag.")
    parser.add_argument("--build-type", default="release", help="Build type, such as release or prerelease.")
    parser.add_argument("--repository", default=os.getenv("GITHUB_REPOSITORY", "rustfs/console"))
    parser.add_argument("--ref", default=os.getenv("GITHUB_REF", ""))
    parser.add_argument("--sha", default=os.getenv("GITHUB_SHA", ""))
    parser.add_argument("--run-id", default=os.getenv("GITHUB_RUN_ID", ""))
    parser.add_argument("--run-attempt", default=os.getenv("GITHUB_RUN_ATTEMPT", ""))
    parser.add_argument("--pnpm-lock", default="pnpm-lock.yaml", help="pnpm-lock.yaml path.")
    parser.add_argument("--workflow", default="release.yml", help="Workflow that assembled these assets.")
    return parser.parse_args()


def load_packages(lock_path: str) -> list[dict]:
    with open(lock_path, "r", encoding="utf-8") as handle:
        docs = [doc for doc in yaml.safe_load_all(handle) if isinstance(doc, dict)]
    if not docs:
        raise RuntimeError(f"no YAML lockfile document found in {lock_path}")

    # pnpm can emit a self-managed config document before the project lock.
    # The project lockfile is the document with the most resolved packages.
    doc = max(docs, key=lambda item: len(item.get("packages") or {}))
    packages = []
    for key in (doc.get("packages") or {}):
        name, separator, version = str(key).rpartition("@")
        if not separator or not version or "(" in version:
            continue
        packages.append({"name": name, "version": version})
    return packages


def utc_now() -> str:
    return dt.datetime.now(dt.UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def safe_version(version: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", version).strip("-") or "unknown"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def npm_purl(name: str, version: str) -> str:
    encoded = name.replace("@", "%40", 1) if name.startswith("@") else name
    return f"pkg:npm/{encoded}@{version}"


def component_from_package(package: dict) -> dict:
    return {
        "type": "library",
        "name": package["name"],
        "version": package["version"],
        "purl": npm_purl(package["name"], package["version"]),
    }


def build_sbom(packages: list[dict], args: argparse.Namespace, timestamp: str) -> dict:
    components = [component_from_package(package) for package in packages]
    components.sort(key=lambda item: (item["name"], item.get("version", "")))
    component_version = args.version.lstrip("v")

    return {
        "bomFormat": "CycloneDX",
        "specVersion": "1.6",
        "serialNumber": f"urn:uuid:{uuid.uuid4()}",
        "version": 1,
        "metadata": {
            "timestamp": timestamp,
            "tools": {
                "components": [
                    {
                        "type": "application",
                        "name": "pnpm-lock.yaml",
                        "version": "lockfileVersion 9.0",
                    },
                    {
                        "type": "application",
                        "name": "generate_release_supply_chain_assets.py",
                        "version": "1",
                    },
                ]
            },
            "component": {
                "type": "application",
                "name": PACKAGE,
                "version": component_version,
                "purl": f"pkg:generic/{PACKAGE}@{component_version}",
            },
        },
        "components": components,
    }


def is_release_asset(path: Path) -> bool:
    name = path.name
    if name.endswith((".sbom.cdx.json", ".provenance.json", ".sha256", ".sha256.sigstore.json")):
        return False
    return name.endswith((".zip", ".tar.gz", ".tgz"))


def build_provenance(asset_dir: Path, args: argparse.Namespace, timestamp: str) -> dict:
    subjects = []
    for asset in sorted(path for path in asset_dir.rglob("*") if path.is_file() and is_release_asset(path)):
        subjects.append(
            {
                "name": asset.name,
                "digest": {"sha256": sha256_file(asset)},
            }
        )

    if not subjects:
        raise RuntimeError(f"no release assets found in {asset_dir}")

    workflow_ref = f"{args.repository}/.github/workflows/{args.workflow}"
    invocation = args.run_id
    if args.run_attempt:
        invocation = f"{invocation}/attempts/{args.run_attempt}" if invocation else args.run_attempt

    return {
        "_type": "https://in-toto.io/Statement/v1",
        "subject": subjects,
        "predicateType": "https://slsa.dev/provenance/v1",
        "predicate": {
            "buildDefinition": {
                "buildType": "https://github.com/ActionsWorkflow@v1",
                "externalParameters": {
                    "workflow": workflow_ref,
                    "ref": args.ref,
                    "tag": args.tag,
                    "version": args.version,
                    "buildType": args.build_type,
                },
                "internalParameters": {
                    "sha": args.sha,
                    "repository": args.repository,
                },
                "resolvedDependencies": [
                    {
                        "uri": f"git+https://github.com/{args.repository}.git",
                        "digest": {"gitCommit": args.sha},
                    }
                ],
            },
            "runDetails": {
                "builder": {"id": f"https://github.com/{args.repository}/actions"},
                "metadata": {
                    "invocationId": invocation,
                    "startedOn": timestamp,
                    "finishedOn": timestamp,
                },
            },
        },
    }


def write_json(path: Path, payload: dict) -> None:
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, sort_keys=True)
        handle.write("\n")


def main() -> int:
    args = parse_args()
    asset_dir = Path(args.asset_dir)
    if not asset_dir.is_dir():
        raise RuntimeError(f"asset directory does not exist: {asset_dir}")

    timestamp = utc_now()
    packages = load_packages(args.pnpm_lock)
    version = safe_version(args.version)

    sbom_path = asset_dir / f"{PACKAGE}-{version}.sbom.cdx.json"
    provenance_path = asset_dir / f"{PACKAGE}-{version}.provenance.json"

    write_json(sbom_path, build_sbom(packages, args, timestamp))
    write_json(provenance_path, build_provenance(asset_dir, args, timestamp))

    print(f"Generated {sbom_path}")
    print(f"Generated {provenance_path}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
