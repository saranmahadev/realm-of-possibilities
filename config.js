// All tunables in one place.
export const config = {
  port: 8787,
  llm: {
    url: 'http://127.0.0.1:8092/v1/chat/completions',
    model: 'qwen3.6-35b-a3b-flash',
    concurrency: 2,      // requests in flight; raise if llama-server runs with -np > 1
    timeoutMs: 90000,
    temperature: 0.85,
    maxTokens: 260,
  },
  world: { sx: 48, sy: 22, sz: 48, seed: 1337, waterLevel: 5 },
  tickMs: 500,           // real ms per tick at 1x speed
  ticksPerDay: 240,
  adultDays: 4,
  lifespanDays: 26,      // +/- 5 per person
  popCap: 24,            // living population ceiling (keeps LLM load bounded)
  gestationDays: 0.4,
  birthCooldownDays: 1,
  foundingChildren: 8,   // Adam and Eve design this many children
  angelSeats: 7,         // seats on the Council of Angels
  councilQuorum: 2,      // fewest angels that can pass a change
  consultsPerDay: 30,    // most outside-world lookups the whole realm may make per day (when the human opens it)
  mercyPop: 3,           // at or below this many living mortals the Council cannot do harm
  checkpointEvery: 120,
};
