import test from "node:test"
import assert from "node:assert/strict"
import { createByteFormatter } from "../../lib/storage-units"
import { getBytes } from "../../lib/functions"
import { formatQuotaUsageDisplay, parseQuotaForm, quotaFormValue } from "../../lib/bucket-quota-display"

const decimal = createByteFormatter("decimal", "en-US")
const binary = createByteFormatter("binary", "en-US")

test("SI and IEC use different bases and correct unit labels", () => {
  const cases = [
    [0, "0 B", "0 B"],
    [999, "999 B", "999 B"],
    [1000, "1.0 KB", "1,000 B"],
    [1001, "1.0 KB", "1,001 B"],
    [1023, "1.0 KB", "1,023 B"],
    [1024, "1.0 KB", "1.0 KiB"],
    [1025, "1.0 KB", "1.0 KiB"],
    [1500, "1.5 KB", "1.5 KiB"],
    [10 ** 12, "1.0 TB", "931.3 GiB"],
    [20 * 10 ** 12, "20.0 TB", "18.2 TiB"],
  ] as const
  for (const [bytes, si, iec] of cases) {
    assert.equal(decimal(bytes), si)
    assert.equal(binary(bytes), iec)
  }
})

test("exact powers promote to the next unit, but rounding alone does not", () => {
  for (const [format, base, labels] of [
    [decimal, 1000, ["B", "KB", "MB", "GB", "TB", "PB", "EB"]],
    [binary, 1024, ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"]],
  ] as const) {
    labels.slice(1).forEach((label, index) => {
      const boundary = base ** (index + 1)
      // At large sizes, a one-byte delta is not representable by a Number.
      const delta = Math.max(1, boundary * Number.EPSILON)
      assert.ok(format(boundary - delta).endsWith(` ${labels[index]}`))
      assert.equal(format(boundary), `1.0 ${label}`)
      assert.equal(format(boundary + delta), `1.0 ${label}`)
    })
  }
})

test("the largest supported units handle values above an exabyte and exbibyte", () => {
  assert.equal(decimal(10 ** 21), "1,000.0 EB")
  assert.equal(binary(2 ** 70), "1,024.0 EiB")
  assert.ok(binary(Number.MAX_VALUE).endsWith(" EiB"))
})

test("uint64 quotas retain the unit boundary and exact percentage above Number.MAX_SAFE_INTEGER", () => {
  assert.equal(decimal(10n ** 18n - 1n), "1,000.0 PB")
  assert.equal(decimal(10n ** 18n), "1.0 EB")
  assert.equal(binary(2n ** 60n - 1n), "1,024.0 PiB")
  assert.equal(binary(2n ** 60n), "1.0 EiB")
  assert.equal(binary(0n), "0 B")
  assert.equal(binary(-1n), "--")
  assert.equal(formatQuotaUsageDisplay(0n, 2n ** 60n, binary), "0 B (0.0%)")
  assert.equal(formatQuotaUsageDisplay(2n ** 59n, 2n ** 60n, binary), "512.0 PiB (50.0%)")
  assert.equal(formatQuotaUsageDisplay(9007199254740993n, 1n, binary), "8.0 PiB (900719925474099300.0%)")
})

test("quota editing round-trips exact byte limits and chooses only evenly divisible units", () => {
  assert.deepEqual(quotaFormValue(null), { size: "1", unit: "GiB" })
  assert.deepEqual(quotaFormValue(1073741824), { size: "1", unit: "GiB" })
  for (const quota of [1n, 1025n, 2n ** 53n + 1n, 2n ** 64n - 1n]) {
    const form = quotaFormValue(quota)
    assert.deepEqual(form, { size: quota.toString(), unit: "B" })
    assert.equal(parseQuotaForm(form.size, form.unit), quota)
  }
})

test("quota editing rejects zero, noncanonical values, and overflow after scaling", () => {
  for (const size of ["", "0", "01", "-1", "1.5", "1e3", " 1", "18446744073709551616"]) {
    assert.throws(() => parseQuotaForm(size, "B"))
  }
  assert.throws(() => parseQuotaForm("16384", "PiB"))
})

test("sizes and byte rates observe locale and one decimal place for scaled values", () => {
  assert.equal(createByteFormatter("decimal", "de-DE")(1250, "--", "/s"), "1,3 KB/s")
  assert.equal(binary(1250, "--", "/s"), "1.2 KiB/s")
  assert.equal(binary(0.5, "--", "/s"), "0.5 B/s")
})

test("missing or invalid bytes do not display as zero or acquire a rate suffix", () => {
  for (const bytes of [undefined, null, NaN, Infinity, -Infinity, -1]) {
    assert.equal(binary(bytes), "--")
    assert.equal(decimal(bytes, "Unknown", "/s"), "Unknown")
  }
})

test("the default formats bytes in IEC", () => {
  assert.equal(createByteFormatter(undefined, "en-US")(1024), "1.0 KiB")
})

test("display formatting does not change quota and bandwidth input conversions", () => {
  assert.equal(getBytes("1.5", "GiB"), String(1.5 * 1024 ** 3))
  assert.equal(getBytes("8", "Mi", true), String(8 * 1024 ** 2))
})
