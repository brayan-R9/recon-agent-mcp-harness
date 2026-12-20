const command = process.argv[2];

console.error(`[recon] Unknown placeholder command: ${command ?? "(missing)"}`);
process.exitCode = 1;
