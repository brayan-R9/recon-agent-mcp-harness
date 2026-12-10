const command = process.argv[2];

const messages = {
  "dev:core": "dev:core is not implemented yet; Milestone 3 adds the core service.",
  "dev:web": "dev:web is not implemented yet; Milestone 6 adds the web UI.",
  eval: "eval is not implemented yet; Milestone 4 adds the live evaluation. No model was called."
};

const message = messages[command];

if (message) {
  console.error(`[recon] ${message}`);
} else {
  console.error(`[recon] Unknown placeholder command: ${command ?? "(missing)"}`);
}

process.exitCode = 1;
