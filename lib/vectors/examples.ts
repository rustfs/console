import type { InputVector } from "./client"

// Deterministic sample points for testing retrieval, independent of any embedding provider.
const documents = [
  ["设置对象生命周期规则", "按前缀管理对象的保留期限。", [0.96, 0.13, 0.08, 0.05]],
  ["清理历史版本", "为历史版本设置过期时间。", [0.84, 0.34, 0.1, 0.07]],
  ["生命周期与存储分层", "根据访问频率转移对象。", [0.56, 0.21, 0.63, 0.12]],
  ["为存储桶添加生命周期规则", "为整个存储桶设置对象过期规则。", [0.75, 0.46, 0.22, 0.06]],
  ["启用存储桶版本控制", "保存对象的多个版本。", [0.25, 0.74, 0.41, 0.08]],
  ["自动删除过期对象", "通过生命周期管理节省存储空间。", [0.91, 0.2, 0.23, 0.12]],
  ["查看访问审计记录", "按时间查询访问记录。", [0.19, 0.32, 0.08, 0.86]],
  ["Object lifecycle rules", "Apply expiration rules to a bucket.", [0.89, 0.22, 0.13, 0.12]],
] as const

export function sampleVectors(dimension: number): InputVector[] {
  return documents.map(([title, body, values], i) => ({
    key: `doc-00${i + 1}`,
    data: { float32: Array.from({ length: dimension }, (_, j) => values[j % values.length]) },
    metadata: { title, body, lang: i === documents.length - 1 ? "en" : "zh" },
  }))
}
