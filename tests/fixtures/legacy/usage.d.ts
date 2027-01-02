// Supplied by the account usage test harness.
export declare function useLegacyReader(): {
  forceOnMount: boolean
  listBuckets: (options?: { force?: boolean }) => Promise<{ Buckets: { Name: string; CreationDate?: Date }[] }>
  getBucketPolicyStatus: (bucket: string) => Promise<unknown>
}
