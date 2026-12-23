// The cloud runner's way in (クラウド実行 Level 1): the one place that resolves a runner's key, id and pass to a delivery and
// its member. A `CloudRunnerCaller` is made only there, so no other code can name a company, a member or an occurrence for a runner.
export default { file: 'server/src/services/jobs/cloud-runs.ts', types: ['CloudRunnerCaller'] }
