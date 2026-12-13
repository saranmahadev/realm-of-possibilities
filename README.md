# 🌍 Realm of Possibilities

> A voxel island where a **mortal society of local-LLM agents**, founded by Adam and Eve, lives, dies and evolves with
> **no scripted laws, roles or culture**. You are the only God.

Everything runs on your own machine: one local model served by [llama.cpp](https://github.com/ggml-org/llama.cpp) (or any
OpenAI-compatible server), a tiny Node harness, and a Three.js dashboard. No cloud, no API keys.

The experiment is about **emergent, human-like behaviour**. The engine only bounds and validates; it never scripts outcomes.
You stop writing behaviour and start writing *conditions*, then watch.

---

## ✨ What it looks like (from a real run, ~2,400 ticks, none of it scripted)

- Adam invented the **stone handaxe**, then a refined one; the society went on to invent hammers, knives, a fire pit and a
  hafted digging stick.
- **Vesper**, *"dreamy, refuses to touch the ground"*, prayed three times for wings. Later she rewrote her own identity:
  *"The wind does not feed. I must walk to the fruit."*
- **Thalric** prayed for Smithing, then rewrote who he was: *"I do not pray for tools. I learn the trades that create them."*
- **Caelum** died of thirst at 4.6 and became an **Angel**. **Eve** died of starvation and became one too, then proposed
  blooming 12 berry bushes. **Her own dead son voted against her**, and the Council rejected it.

1,000+ independent thoughts, 22 identity rewrites, 6 prayers, 2 deaths, 5 births. Hardware is the scarcity: the model handles
roughly one request at a time, so compute is this world's physics.

---

## 🚀 Quick start

```bash
git clone https://github.com/saranmahadev/realm-of-possibilities.git
cd realm-of-possibilities
npm install

# 1. start a llama.cpp server (example)
llama-server -m your-model.gguf --port 8092 -np 2

# 2. run the realm, then open http://127.0.0.1:8787
npm start

npm run resume                  # continue from data/
npm run kill                    # hard-terminate from any terminal
npm run kill -- stop            # save + exit
```

Requires Node 18+. Point the realm at your model in `config.js` (`llm.url`, `llm.model`), or add servers later from the
dashboard's **Compute** tab.

---

## 🧬 The people

| System | How it works |
|---|---|
| **Founding** | Adam and Eve design their first eight children together (Eve sees Adam's choices and must differ). |
| **Identity** | Everyone is born with a character sheet and can rewrite who they are as they live. |
| **Needs** | Hunger, thirst, energy, social, health. Sleeping inside walls you built restores more. |
| **Life cycle** | Adults of opposite sex can choose to have children. People age and die (old age, thirst, hunger). Children inherit some lessons and map knowledge. |
| **Memory** | Human-like: importance decides what lasts, a cue brings an old memory back, routine fades into a gist, the weakest memories are forgotten, details return on demand (`recall`), notes are never forgotten. |
| **Discovery** | They only know the part of the island they have seen or been told about (`explore`, `share_map`). Recipes are known only if discovered or taught (`teach`). |
| **Profiles** | Every person is a profile: `data/agents/<id>-<Name>/profile.json` and `memory.jsonl`. |

## 🛠️ Doing anything

- `do` accepts any attempt in plain words. The **Game Master** (the model, bounded by the engine) judges a *new* kind of
  attempt once and saves the ruling in the **Rulebook** (items, recipes, resources), so the same attempt later is instant and
  consistent.
- Tools make harvests bigger and wear out; practice makes people faster, and masters more productive.
- Specialised **professions** need permission: a brand-new one is requested through `request_profession` and shows up in the
  **God** tab for you to grant or deny. Once granted it exists for everyone.
- Invented structure blocks can be built; searches can reveal new resources (clay, fish, ...).

## 😇 Angels and the Council

An adult who dies may choose to become an **Angel** (up to 7 seats). Angels are unseen by the living and cannot change the
world alone: they **propose** (famine, plenty, floods, storms, gifts, omens) and the Council **votes**; a majority enacts it.

- Changes are bounded by strength, duration and cooldown.
- A **mercy rule** blocks harm when only a few mortals remain.
- The Council can **expel** an angel; so can you. **Expulsion is permanent deletion**: the profile is erased and they never return.

## 🙏 You, the God

- **God tab**: answer a prayer, ignore it (silently), or speak first; grant or deny new callings.
- **Compute tab**: add model servers (checked before they are added), set parallel slots and a role per server
  (everything / everyday thinking / big decisions), turn dials (population cap, thought length, imagination), and open or
  close the outside world.
- **Controls**: Pause / Step / speed, **Stop + save**, **KILL** (aborts every model call at once), Ctrl+C, `npm run kill`.

## 🌐 Outside world (optional, off by default)

The harness, never the people, fetches Wikipedia and sites you list: https only, no private addresses, no redirects,
size/time caps, a daily limit, every lookup logged. Results come back as plain text framed as an old book. The open web is
deliberately not offered. Prompt injection through outside text is mitigated by framing, not eliminated.

---

## 🗂️ Architecture

```
harness/   server.js: tick loop, event log, controls, HTTP + WebSocket
sim/       sim.js world & agent loop | mind.js prompts | memory.js human-like memory
           gm.js Game Master + Rulebook | council.js Angels & votes | net.js outside world
           llm.js model pool | store.js folder-locked storage | world.js voxel island | rng.js seeded RNG
dashboard/ Three.js viewer: Society, Agent, Feed, God, Rules, Angels, Compute tabs
scripts/   kill.js
data/      the world and every profile      (generated, git-ignored)
logs/      append-only events-*.jsonl       (generated, git-ignored)
```

**Safety by design:** everything the realm stores lives inside this folder, and the code refuses any path outside it. Kill and
stop work at every layer.

## ⚙️ Configuration (`config.js`)

| Key | Default | Meaning |
|---|---|---|
| `port` | `8787` | Dashboard port |
| `llm.url` / `llm.model` | `127.0.0.1:8092` / `qwen3.6-35b-a3b-flash` | Model server |
| `llm.concurrency` | `2` | Requests in flight (raise if `llama-server` runs with `-np > 1`) |
| `ticksPerDay` | `240` | Length of a day |
| `lifespanDays` | `26 ± 5` | Mortality |
| `popCap` | `24` | Living population ceiling (keeps LLM load bounded) |
| `angelSeats` / `councilQuorum` | `7` / `2` | Council size and fewest angels that can pass a change |
| `mercyPop` | `3` | At or below this many mortals, the Council cannot do harm |
| `consultsPerDay` | `30` | Outside-world lookups per day, when opened |

## ⚠️ Known limits

- Runs longer than a few minutes were only spot-checked with the real model.
- The Game Master started too strict and was tuned toward generous Stone Age rules.
- These are language models playing characters. Nothing here claims consciousness.

## 🧭 Design principles

1. Prefer open-ended systems (Game Master, Council ops, Rulebook) over fixed action menus.
2. Hardware is the scarcity; let the society feel it.
3. Memory is human-like and discovery is progressive.
4. The human is God, and can always pull the plug.

*Built with Node, `ws`, Three.js and a local LLM.*
