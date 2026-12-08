/*
 * Public site configuration.
 * Leave workerUrl empty to show the read-only snapshot GUI (the default).
 * To enable fresh runs, set it to your deployed HTTPS Worker origin, e.g.
 *   workerUrl: "https://chronos-bench-api.example.workers.dev",
 * then publish this static site. Never put a GitHub token or password here;
 * the Worker keeps its GitHub credential as a Cloudflare secret.
 */
window.CHRONOS_CONFIG = {
  workerUrl: "",
  repoOwner: "avangardistic",
  repoName: "chronos-bench",
};
