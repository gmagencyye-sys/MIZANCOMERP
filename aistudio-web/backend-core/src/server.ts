import { createProductionMizanRuntime } from "./http/node-server.js";

/**
 * MIZAN ERP — Production Node.js HTTP Server Entry Point (ADR-023 / Phase C)
 *
 * Fails closed immediately if required environment variables are missing or invalid.
 * Never runs database migrations automatically.
 * Handles SIGINT and SIGTERM with graceful HTTP draining and PostgreSQL pool shutdown.
 */
async function main(): Promise<void> {
  const runtime = createProductionMizanRuntime(process.env);
  const address = await runtime.start();

  process.stdout.write(
    JSON.stringify({
      event: "mizan_backend_started",
      architecture: "ADR-023",
      env: runtime.config.appEnv,
      host: address.host,
      port: address.port,
      server_ai_enabled: runtime.config.serverAiEnabled,
    }) + "\n"
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(JSON.stringify({ event: "mizan_backend_stopping", signal }) + "\n");
    try {
      await runtime.stop();
      process.exit(0);
    } catch (err) {
      process.stderr.write(
        JSON.stringify({
          event: "mizan_backend_shutdown_error",
          message: err instanceof Error ? err.message : String(err),
        }) + "\n"
      );
      process.exit(1);
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

main().catch((err: unknown) => {
  process.stderr.write(
    JSON.stringify({
      event: "mizan_backend_startup_failed",
      message: err instanceof Error ? err.message : String(err),
    }) + "\n"
  );
  process.exit(1);
});
