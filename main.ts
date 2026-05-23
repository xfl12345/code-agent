import { main } from "./src/cli/main.ts";

if (import.meta.main) {
  main(Deno.args).catch((err: Error) => {
    console.error(`Fatal: ${err.message}`);
    Deno.exit(1);
  });
}
