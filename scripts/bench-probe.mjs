// Preloaded into a benchmarked CLI run: reports the process's peak memory (KiB) on exit.
process.on('exit', () =>
  process.stderr.write(`ARCHWISE_MAXRSS=${process.resourceUsage().maxRSS}\n`),
);
