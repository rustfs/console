import base64
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GENERATOR = ROOT / "scripts/security/generate_release_supply_chain_assets.py"
VERIFIER = ROOT / "scripts/security/verify_release_supply_chain_assets.py"

VERSION = "v0.1.51"
COMMIT = "0123456789abcdef0123456789abcdef01234567"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def integrity(payload: bytes) -> str:
    return "sha512-" + base64.b64encode(payload).decode()


class ConsoleSupplyChainAssetsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.assets = self.root / "supply-chain"
        self.assets.mkdir()
        self.zip = self.assets / f"rustfs-console-{VERSION}.zip"
        self.zip.write_bytes(b"console-release-zip")
        self.zip_sha = sha256(self.zip)
        self.metadata = self.root / "build-metadata.json"
        self.metadata.write_text(
            json.dumps(
                {
                    "schema": 1,
                    "version": VERSION,
                    "repository": "rustfs/console",
                    "workflow": "release.yml",
                    "ref": "refs/tags/" + VERSION,
                    "commit": COMMIT,
                    "run_id": "777",
                    "run_attempt": "1",
                    "started_at": "2026-12-31T00:00:00Z",
                    "finished_at": "2026-12-31T00:05:00Z",
                    "artifact": self.zip.name,
                    "zip_sha256": self.zip_sha,
                }
            ),
            encoding="utf-8",
        )
        # Two YAML documents: a pnpm self-managed config lock followed by the
        # project lock. Only the project lock's packages are part of the SBOM.
        self.lock = self.root / "pnpm-lock.yaml"
        self.lock.write_text(
            "---\n"
            "lockfileVersion: '9.0'\n"
            "importers:\n"
            "  .:\n"
            "    configDependencies: {}\n"
            "packages:\n"
            "  '@pnpm/exe.linux-x64@12.31.0':\n"
            "    resolution: {integrity: " + integrity(b"pnpm-exe") + "}\n"
            "---\n"
            "lockfileVersion: '9.0'\n"
            "settings:\n"
            "  autoInstallPeers: true\n"
            "importers:\n"
            "  .:\n"
            "    dependencies:\n"
            "      next:\n"
            "        specifier: 16.4.6\n"
            "        version: 16.4.6\n"
            "    devDependencies:\n"
            "      typescript:\n"
            "        specifier: ^6.0.3\n"
            "        version: 6.0.3\n"
            "packages:\n"
            "  next@16.4.6:\n"
            "    resolution: {integrity: " + integrity(b"next") + "}\n"
            "  '@aws-sdk/client-s3@3.1108.0':\n"
            "    resolution: {integrity: " + integrity(b"aws-sdk") + "}\n"
            "  typescript@6.0.3:\n"
            "    resolution: {integrity: " + integrity(b"typescript") + "}\n",
            encoding="utf-8",
        )

    def tearDown(self):
        self.tmp.cleanup()

    def generate(self, lock: Path | None = None, metadata: Path | None = None, expect_ok: bool = True):
        result = subprocess.run(
            [
                sys.executable,
                str(GENERATOR),
                "--asset-dir",
                str(self.assets),
                "--version",
                VERSION,
                "--tag",
                VERSION,
                "--build-type",
                "release",
                "--repository",
                "rustfs/console",
                "--ref",
                "refs/tags/" + VERSION,
                "--sha",
                COMMIT,
                "--run-id",
                "777",
                "--run-attempt",
                "1",
                "--pnpm-lock",
                str(lock or self.lock),
                "--build-metadata",
                str(metadata or self.metadata),
                "--update-checksums",
                "--workflow",
                "release.yml",
            ],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )
        if expect_ok:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def verify(self):
        return subprocess.run(
            [sys.executable, str(VERIFIER), "--asset-dir", str(self.assets), "--version", VERSION],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )

    def test_generates_records_from_project_lock_document(self):
        self.generate()
        sbom = json.loads((self.assets / f"rustfs-console-{VERSION}.sbom.cdx.json").read_text(encoding="utf-8"))
        provenance = json.loads(
            (self.assets / f"rustfs-console-{VERSION}.provenance.json").read_text(encoding="utf-8")
        )
        self.assertEqual(sbom["bomFormat"], "CycloneDX")
        self.assertEqual(sbom["specVersion"], "1.6")
        names = {component["name"] for component in sbom["components"]}
        self.assertEqual(names, {"next", "@aws-sdk/client-s3", "typescript"})
        self.assertNotIn("@pnpm/exe.linux-x64", names)
        properties = {item["name"]: item["value"] for item in sbom["metadata"]["properties"]}
        self.assertIn("not an observed distribution inventory", properties["rustfs:sbom:scope"])
        self.assertEqual(len(properties["rustfs:sbom:lockfile-sha256"]), 64)
        scoped = [c for c in sbom["components"] if c["name"] == "@aws-sdk/client-s3"][0]
        self.assertEqual(scoped["purl"], "pkg:npm/%40aws-sdk/client-s3@3.1108.0")
        self.assertEqual(scoped["hashes"][0]["alg"], "SHA-512")
        self.assertEqual(provenance["subject"], [{"name": self.zip.name, "digest": {"sha256": self.zip_sha}}])
        producer = provenance["predicate"]["buildDefinition"]["internalParameters"]["producers"][0]
        self.assertEqual(producer["run_id"], "777")
        self.assertEqual(producer["zip_sha256"], self.zip_sha)
        run_metadata = provenance["predicate"]["runDetails"]["metadata"]
        self.assertEqual(run_metadata["startedOn"], "2026-12-31T00:00:00Z")
        self.assertEqual(run_metadata["finishedOn"], "2026-12-31T00:05:00Z")

        check = self.verify()
        self.assertEqual(check.returncode, 0, check.stderr)

        # Retry of the publication job with the original build artifact keeps
        # the same subject digest and a valid checksum manifest.
        self.generate()
        retry = self.verify()
        self.assertEqual(retry.returncode, 0, retry.stderr)

    def test_missing_project_lock_data_fails(self):
        empty = self.root / "empty-lock.yaml"
        empty.write_text("---\nlockfileVersion: '9.0'\nimporters:\n  .: {}\npackages: {}\n", encoding="utf-8")
        result = self.generate(lock=empty, expect_ok=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no project dependency document", result.stderr.lower())

    def test_build_metadata_zip_digest_mismatch_fails(self):
        wrong = self.root / "bad-metadata.json"
        bad = json.loads(self.metadata.read_text(encoding="utf-8"))
        bad["zip_sha256"] = "0" * 64
        wrong.write_text(json.dumps(bad), encoding="utf-8")
        result = self.generate(metadata=wrong, expect_ok=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("zip digest does not match", result.stderr.lower())


if __name__ == "__main__":
    unittest.main()
