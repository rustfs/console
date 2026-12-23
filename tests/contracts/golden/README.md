# RustFS Admin Golden Wire-Contract Fixtures

The JSON files in this directory are verbatim copies of the canonical golden wire
fixtures generated from the real Rust wire structs in the `rustfs` repository
(`contracts/golden/*.json`).

## Regenerating and Synchronizing Fixtures

From the `rustfs` repository root:

```sh
UPDATE_GOLDEN=1 cargo test -p rustfs --test golden_admin_wire_contracts
```

Then copy `contracts/golden/*.json` from `rustfs` into `tests/contracts/golden/`
in `console` without hand-editing the JSON payloads, and verify both sides:

```sh
# In rustfs:
cargo test -p rustfs --test golden_admin_wire_contracts

# In console:
pnpm test:run
```

## Covered Contracts

- `oidc_config.json` — `GET /rustfs/admin/v3/oidc/config` (`OidcConfigListResponse` / `OidcConfigView`)
- `kms_status.json` — `GET /rustfs/admin/v3/kms/service-status` (`KmsStatusResponse` / `KmsConfigSummary`)
- `pool_status_drained.json` — `GET /rustfs/admin/v3/pools/list` item (`AdminPoolStatus` with `usedSize: 0`)
- `rebalance_status_stopping.json` — `GET /rustfs/admin/v3/rebalance/status` (`RebalanceAdminStatus` with `stopping: true` and per-pool `lastError`)
- `bucket_quota_unmeasured.json` — `GET /rustfs/admin/v3/quota/{bucket}` (`BucketQuotaResponse` with `size: null` and 1.5 GiB quota)
- `service_account.json` — `GET /rustfs/admin/v3/info-service-account` (`InfoServiceAccountResp` with `impliedPolicy: true`, omitted `expiration`)
- `site_replication_resync.json` — `POST /rustfs/admin/v3/site-replication/resync/op` (`SRResyncOpStatus` with pending/running/failed buckets)
- `background_heal_status.json` — `POST /rustfs/admin/v3/background-heal/status` (`BackgroundHealStatus` with completed `healed_items`)
