export default {
  projects: [{ name: "e2e", testDir: "./tests/e2e", testMatch: "visual-regression.spec.ts" }],
  workers: 1,
  retries: 0,
  timeout: 60000,
  reporter: [["json", { outputFile: "/tmp/result.json" }]],
  outputDir: "/tmp/visual-results",
  snapshotPathTemplate: "/snapshots/{arg}-{projectName}-{platform}{ext}",
};
