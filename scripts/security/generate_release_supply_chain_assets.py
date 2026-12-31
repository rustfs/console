#!/usr/bin/env python3
import argparse
import base64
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
    parser.add_argument("--build-metadata", help="Build metadata JSON recorded by the build job.")
    parser.add_argument("--workflow", default="release.yml", help="Workflow that assembled these assets.")
    parser.add_argument("--update-checksums", action="store_true", help="Rewrite SHA256SUMS after generating the supply-chain files.")
    return parser.parse_args()


def load_lock_document(lock_path: str) -> dict:
    with open(lock_path, "r", encoding="utf-8") as handle:
        docs = [doc for doc in yaml.safe_load_all(handle) if isinstance(doc, dict)]
    if not docs:
        raise RuntimeError(f"no YAML lockfile document found in {lock_path}")

    # pnpm can emit a self-managed config document before the project lock.
    # Select the document that declares the project root dependencies.
    for document in docs:
        importer = (document.get("importers") or {}).get(".") or {}
        if importer.get("dependencies") or importer.get("devDependencies"):
            return document
    raise RuntimeError(f"no project dependency document found in {lock_path}")


def load_packages(lock_path: str) -> list[dict]:
    document = load_lock_document(lock_path)
    packages = []
    for key, entry in (document.get("packages") or {}).items():
        name, separator, version = str(key).rpartition("@")
        if not separator or not version or "(" in version:
            continue
        package = {"name": name, "version": version}
        resolution = entry.get("resolution") if isinstance(entry, dict) else None
        integrity = resolution.get("integrity") if isinstance(resolution, dict) else None
        if isinstance(integrity, str) and integrity.startswith("sha512-"):
            try:
                package["sha512"] = base64.b64decode(integrity.split("-", 1)[1]).hex()
            except Exception as exc:  # noqa: BLE001 - reject malformed lockfile data
                raise RuntimeError(f"invalid sha512 integrity for {key}") from exc
        packages.append(package)
    if not packages:
        raise RuntimeError(f"no packages found in {lock_path}")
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
    component = {
        "type": "library",
        "name": package["name"],
        "version": package["version"],
        "purl": npm_purl(package["name"], package["version"]),
    }
    if package.get("sha512"):
        component["hashes"] = [{"alg": "SHA-512", "content": package["sha512"]}]
    return component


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
            "properties": [
                {
                    "name": "rustfs:sbom:scope",
                    "value": "resolved pnpm-lock.yaml project dependency inventory including development and platform-specific packages; not an observed distribution inventory",
                },
                {
                    "name": "rustfs:sbom:source",
                    "value": args.pnpm_lock,
                },
                {
                    "name": "rustfs:sbom:lockfile-sha256",
                    "value": sha256_file(Path(args.pnpm_lock)),
                },
            ],
        },
        "components": components,
    }


def load_build_metadata(path: str | None) -> dict | None:
    if not path:
        return None
    metadata_path = Path(path)
    if not metadata_path.is_file():
        raise RuntimeError(f"build metadata does not exist: {path}")
    data = json.loads(metadata_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise RuntimeError("build metadata must be a JSON object")
    return data


def is_release_asset(path: Path) -> bool:
    name = path.name
    if name.endswith((".sbom.cdx.json", ".provenance.json", ".sha256", ".sha256.sigstore.json", ".sigstore.json")):
        return False
    return name.endswith((".zip", ".tar.gz", ".tgz"))


def build_provenance(asset_dir: Path, args: argparse.Namespace, timestamp: str, metadata: dict | None) -> dict:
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

    producer_sha = args.sha
    producer_ref = args.ref
    producer_workflow = args.workflow
    if metadata:
        artifact = metadata.get("artifact")
        zip_sha256 = metadata.get("zip_sha256")
        if artifact:
            match = next((subject for subject in subjects if subject["name"] == artifact), None)
            if match is None:
                raise RuntimeError(f"build metadata artifact {artifact} is missing from the release assets")
            if zip_sha256 and match["digest"]["sha256"] != zip_sha256:
                raise RuntimeError("build metadata zip digest does not match the release zip")
        if args.sha and metadata.get("commit") and metadata["commit"] != args.sha:
            raise RuntimeError("build metadata commit does not match the release source commit")
        producer_sha = metadata.get("commit") or producer_sha
        producer_ref = metadata.get("ref") or producer_ref
        producer_workflow = metadata.get("workflow") or producer_workflow

    workflow_ref = f"{args.repository}/.github/workflows/{producer_workflow}"
    invocation = args.run_id
    if args.run_attempt:
        invocation = f"{invocation}/attempts/{args.run_attempt}" if invocation else args.run_attempt
    if metadata and metadata.get("run_id"):
        run_id = metadata.get("run_id")
        run_attempt = metadata.get("run_attempt")
        invocation = f"{run_id}/attempts/{run_attempt}" if run_attempt else str(run_id)

    internal_parameters = {
        "sha": producer_sha,
        "repository": args.repository,
    }
    if metadata:
        internal_parameters["producers"] = [metadata]

    metadata_block = {"invocationId": invocation}
    if metadata:
        if metadata.get("started_at"):
            metadata_block["startedOn"] = metadata["started_at"]
        if metadata.get("finished_at"):
            metadata_block["finishedOn"] = metadata["finished_at"]

    return {
        "_type": "https://in-toto.io/Statement/v1",
        "subject": subjects,
        "predicateType": "https://slsa.dev/provenance/v1",
        "predicate": {
            "buildDefinition": {
                "buildType": "https://github.com/ActionsWorkflow@v1",
                "externalParameters": {
                    "workflow": workflow_ref,
                    "ref": producer_ref,
                    "tag": args.tag,
                    "version": args.version,
                    "buildType": args.build_type,
                },
                "internalParameters": internal_parameters,
                "resolvedDependencies": [
                    {
                        "uri": f"git+https://github.com/{args.repository}.git",
                        "digest": {"gitCommit": producer_sha},
                    }
                ],
            },
            "runDetails": {
                "builder": {"id": f"https://github.com/{args.repository}/actions"},
                "metadata": metadata_block,
            },
        },
    }


def update_checksums(asset_dir: Path) -> None:
    names = sorted(
        path.name
        for path in asset_dir.iterdir()
        if path.is_file()
        and (is_release_asset(path) or path.name.endswith((".sbom.cdx.json", ".provenance.json")))
    )
    lines = []
    for name in names:
        lines.append(f"{sha256_file(asset_dir / name)}  {name}")
    (asset_dir / "SHA256SUMS").write_text("\n".join(lines) + "\n", encoding="utf-8")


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
    metadata = load_build_metadata(args.build_metadata)
    version = safe_version(args.version)

    sbom_path = asset_dir / f"{PACKAGE}-{version}.sbom.cdx.json"
    provenance_path = asset_dir / f"{PACKAGE}-{version}.provenance.json"

    write_json(sbom_path, build_sbom(packages, args, timestamp))
    write_json(provenance_path, build_provenance(asset_dir, args, timestamp, metadata))
    if args.update_checksums:
        update_checksums(asset_dir)

    print(f"Generated {sbom_path}")
    print(f"Generated {provenance_path}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
