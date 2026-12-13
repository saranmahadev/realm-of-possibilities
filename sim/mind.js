// Prompt construction for every kind of LLM call: think, reflect, design a child, found a family.
import { words } from './memory.js';

export const FALLBACK_SHEETS = [
  { name: 'Kael', sex: 'male', temperament: 'bold, restless, impatient', values: 'freedom and glory', talent: 'exploring and fighting', quirk: 'never sits still', description: 'A restless explorer who would rather chase the horizon than tend a field.' },
  { name: 'Mira', sex: 'female', temperament: 'gentle, patient, watchful', values: 'family and harmony', talent: 'caring for others and growing food', quirk: 'hums while working', description: 'A nurturer who notices when anyone in the group is struggling.' },
  { name: 'Thorne', sex: 'male', temperament: 'stern, orderly, proud', values: 'rules, duty and fairness', talent: 'organizing people', quirk: 'counts everything', description: 'A natural leader who believes a community needs clear laws.' },
  { name: 'Lyra', sex: 'female', temperament: 'curious, playful, clever', values: 'knowledge and invention', talent: 'building and tinkering', quirk: 'talks to herself', description: 'An inventor who is always trying a stranger way of doing things.' },
  { name: 'Bram', sex: 'male', temperament: 'quiet, stubborn, loyal', values: 'self-reliance and tradition', talent: 'mining stone and building shelter', quirk: 'distrusts newcomers', description: 'A solitary craftsman who trusts only what he has built himself.' },
  { name: 'Sera', sex: 'female', temperament: 'charming, ambitious, shrewd', values: 'influence and trade', talent: 'persuading and bargaining', quirk: 'keeps score of favors', description: 'A schemer who sees every meeting as a chance to gain an ally.' },
  { name: 'Orin', sex: 'male', temperament: 'dreamy, kind, forgetful', values: 'beauty and stories', talent: 'telling stories and teaching', quirk: 'gives things away', description: 'A storyteller who believes memory is what holds a people together.' },
  { name: 'Wren', sex: 'female', temperament: 'skeptical, sharp, blunt', values: 'truth and independence', talent: 'spotting flaws and survival skills', quirk: 'argues for sport', description: 'A critic who questions every custom and refuses to follow without reasons.' },
];

export function identityText(s) {
  return `${s.description || ''} Temperament: ${s.temperament || 'unknown'}. Values: ${s.values || 'unknown'}. Talent: ${s.talent || 'none yet'}. Quirk: ${s.quirk || 'none'}.`.trim();
}

const ACTIONS = `Actions (choose exactly one):
{"type":"move","to":"water|berries|tree|stone|<person name>|<x>,<z>"}
{"type":"gather","what":"berries|wood|stone|<any other resource you have found>"}   (you must be standing next to it)
{"type":"drink"}   (next to water)      {"type":"eat","item":"berries|<any food you carry>"}
{"type":"do","what":"<anything you want to try to make or do, in plain words>"}   (a craft, a tool, a cure, a lesson, a trade, a structure, a search for something... the Game Master judges whether it can work here, what it costs, and whether it needs a trade)
{"type":"request_profession","profession":"<a trade or calling, one word>","why":"<reason>"}   (a trade that already exists you may simply take up; a brand new one needs the sky's permission)
{"type":"teach","to":"<person name>","what":"<something you know how to make>"}
{"type":"sleep"}
{"type":"say","to":"<person name>|all","text":"<short sentence>"}   (heard within 8 tiles)
{"type":"give","to":"<person name>","item":"berries|wood|stone","qty":1}
{"type":"build","block":"wood|stone","at":"<x>,<z>"}   (within 3 tiles; stacks on that spot)
{"type":"propose","to":"<person name>"}   (ask an adult of the opposite sex nearby to have a child)
{"type":"accept","from":"<person name>"}   (agree to a child someone proposed)
{"type":"declare","kind":"law|role|norm|place|agreement","text":"<short>"}   (state something for the whole community)
{"type":"endorse","id":<number>} / {"type":"oppose","id":<number>}   (support or reject a declaration)
{"type":"adopt_role","role":"<any title or kind of work you invent for yourself, in your own words>"}
{"type":"pray","text":"<words, spoken to the sky>"}   (call out to whatever may be beyond this world; it may answer, or never)
{"type":"explore","direction":"north|south|east|west|northeast|northwest|southeast|southwest|any"}   (walk to places you have never seen; you only know the island as far as you have seen it or been told)
{"type":"share_map","to":"<person name>"}   (tell someone next to you everything you know about the land)
{"type":"recall","cue":"<a person or topic>"}   (try hard to remember something specific)
{"type":"note","text":"<something to write down for yourself>"}   (what you write down is never forgotten)
{"type":"wait"}   {"type":"other","text":"<anything else you do>"}`;

const CONSULT = `
{"type":"consult","query":"<a question or topic>"}   (study the old books and scrolls that drift onto the island: scraps of knowledge from some far-off place, often incomplete and never verified)`;

export function systemPrompt(sim, a) {
  const lineage = a.gen === 0
    ? 'You are one of the very first humans.'
    : `You were born into generation ${a.gen}; your parents are ${a.parents.map(id => sim.nameOf(id)).join(' and ')}.`;
  return `You are ${a.name}, a ${a.sex} person living in a brand-new voxel world. There is no history, no government, no rules except nature. ${lineage}
Who you are: ${a.identity}
You have free will. Nobody tells you what is right. Decide as THIS individual would, in line with your own temperament and values; people in this world are different from each other and may disagree, cooperate, compete, teach, invent customs, build, lead or refuse to follow.
Needs (0-100): hunger, thirst, energy, social, health. At 0 you are hurt. Berries grow on bushes (slowly regrow), wood from trees (regrows), stone is mined from hills (finite), water is drunk at the shore. You age and will die; new people are born only when two adults of opposite sex agree to have a child. Nobody assigns jobs: you may take any role you invent, change it, or have none. You only know the parts of the island you have seen or been told about, and your memory is human: ordinary things fade, important things stay, a reminder can bring an old memory back, and what you write down in a note is never forgotten. Sometimes a Voice from the sky may speak; you do not know what it is, and you may believe, doubt or ignore it as you see fit.
Reply with ONLY one JSON object: {"thought":"<private, max 20 words>","action":{...}}
${ACTIONS}${sim.net.enabled ? CONSULT : ''}`;
}

const DIRS = ['east', 'southeast', 'south', 'southwest', 'west', 'northwest', 'north', 'northeast'];
export function compass(dx, dz) {
  const ang = Math.atan2(dz, dx); // +x east, +z south
  return DIRS[((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 8];
}
export function todName(sim) {
  const f = (sim.tick % sim.cfg.ticksPerDay) / sim.cfg.ticksPerDay;
  return f < 0.25 ? 'morning' : f < 0.55 ? 'afternoon' : f < 0.75 ? 'evening' : 'night';
}
const where = (a, x, z) => {
  const dx = x - a.x, dz = z - a.z;
  return `${Math.round(Math.hypot(dx, dz))} tiles ${compass(dx, dz)} at (${x},${z})`;
};

export function thinkPrompt(sim, a) {
  const { world, tick } = sim;
  const n = a.needs, day = Math.floor(tick / sim.cfg.ticksPerDay) + 1;
  const lines = [];
  lines.push(`Day ${day}, ${todName(sim)}. You are ${sim.ageDays(a).toFixed(1)} days old (${sim.isAdult(a) ? 'adult' : 'child'}). Position (x,z)=(${a.x},${a.z}).`);
  lines.push(`Needs: hunger ${Math.round(n.hunger)}, thirst ${Math.round(n.thirst)}, energy ${Math.round(n.energy)}, social ${Math.round(n.social)}, health ${Math.round(n.health)}. You carry: ${sim.gm.invText(a)}.`);
  const knownMakes = sim.gm.known(a).map(r => `${r.name}${a.xp[r.key] >= 5 ? ' (skilled)' : ''}`);
  lines.push(`Your trades: ${a.professions.join(', ') || 'none'}. You know how to make: ${knownMakes.join(', ') || 'nothing special yet'}. Trades that exist in this world: ${Object.keys(sim.gm.professions).join(', ') || 'none yet'}.`);
  lines.push(a.role ? `Your chosen role: ${a.role}.` : 'You have no particular role.');
  const sky = sim.skyStats(a);
  if (sky.calls) lines.push(`You have called out to the sky ${sky.calls} time${sky.calls > 1 ? 's' : ''}; the Voice has answered ${sky.answered}.`);
  const warn = [];
  if (n.hunger < 30) warn.push('you are very hungry');
  if (n.thirst < 30) warn.push('you are very thirsty');
  if (n.energy < 25) warn.push('you are exhausted');
  if (n.social < 20) warn.push('you feel lonely');
  if (warn.length) lines.push('Urgent: ' + warn.join(', ') + '.');

  const others = sim.alive().filter(o => o.id !== a.id)
    .map(o => ({ o, d: Math.hypot(o.x - a.x, o.z - a.z) })).sort((p, q) => p.d - q.d);
  const near = others.filter(e => e.d <= 14).slice(0, 8);
  if (near.length) {
    lines.push('People nearby: ' + near.map(({ o, d }) => {
      const t = a.trust[o.name] ?? 0;
      return `${o.name} (${o.sex}, ${sim.isAdult(o) ? 'adult' : 'child'}${o.role ? ', ' + o.role : ''}, ${Math.round(d)} tiles ${compass(o.x - a.x, o.z - a.z)}, ${o.act ? o.act.label : 'idle'}, trust ${t >= 0 ? '+' : ''}${t})`;
    }).join('; ') + '.');
  } else lines.push('Nobody is nearby.');
  const far = others.length - near.length;
  if (far > 0) lines.push(`${far} other ${far === 1 ? 'person lives' : 'people live'} farther away.`);

  // Only what they have seen or been told about: the rest of the island is unknown to them.
  const k = a.known;
  const wt = world.nearestColumn(4, a.x, a.z, k), br = world.nearestNode('berries', a.x, a.z, tick, k),
    tr = world.nearestNode('tree', a.x, a.z, tick, k), st = world.nearestColumn(3, a.x, a.z, k);
  const found = [
    wt && `water ${where(a, wt.x, wt.z)}`, br && `berries ${where(a, br.x, br.z)}`,
    tr && `tree ${where(a, tr.x, tr.z)}`, st && `stone ${where(a, st.x, st.z)}`,
  ].filter(Boolean);
  const missing = [!wt && 'water', !br && 'berries', !tr && 'trees', !st && 'stone'].filter(Boolean);
  lines.push(`You know about ${sim.exploredPct(a)}% of the island. Nearest known: ${found.join('; ') || 'nothing'}.` + (missing.length ? ` You have not yet found any: ${missing.join(', ')}.` : ''));

  const heard = a.inbox.map(m => m.text).join(' ');
  if (a.inbox.length) {
    lines.push('Just heard: ' + a.inbox.map(m => `${m.from}${m.private ? ' (to you)' : ''}: "${m.text}"`).join(' | '));
    a.inbox = [];
  }
  const pend = a.pending.filter(p => p.expires > tick);
  if (pend.length) lines.push('Child requests for you: ' + pend.map(p => `${p.name} asks to have a child with you (answer with accept from "${p.name}")`).join('; ') + '.');

  const led = sim.ledgerSummary();
  if (led.length) lines.push('Declared in the community:\n' + led.join('\n'));
  if (a.lessons.length) lines.push('What you have learned: ' + a.lessons.slice(-6).map(l => `"${l}"`).join(' '));
  // Memory is cue-driven: only what the situation reminds you of comes to mind.
  const cues = [...near.map(e => e.o.name.toLowerCase()), ...words(heard), ...words(a.role || '')];
  if (n.hunger < 45) cues.push('berries', 'hungry', 'food', 'starving');
  if (n.thirst < 45) cues.push('water', 'thirsty', 'drank');
  if (n.energy < 35) cues.push('tired', 'slept', 'sleep');
  const memBlock = sim.memory.promptBlock(a, cues);
  if (memBlock) lines.push(memBlock);
  lines.push('What do you do next?');
  return lines.join('\n');
}

export function reflectPrompt(sim, a) {
  const mem = a.memories.slice(-24).map(m => `- ${m.text}`).join('\n');
  const known = Object.entries(a.trust).map(([k, v]) => `${k} (${v})`).join(', ') || 'nobody yet';
  return [
    { role: 'system', content: `You are ${a.name}. ${a.identity}\nYou are reflecting privately on recent events. Reply ONLY with JSON: {"lessons":["<max 2 short lessons or beliefs you now hold>"],"trust":{"<name>":<-3..3 change>},"identity":"<optional: ONLY if you have been truly changed by events, rewrite who you are in max 45 words; keep your core temperament and values, plain language, no poetry>"}` },
    { role: 'user', content: `Recent events:\n${mem}\nYour lessons so far: ${a.lessons.slice(-6).join(' | ') || 'none'}\nPeople you know and trust: ${known}\nReflect.` },
  ];
}

const SHEET_FORMAT = `{"name":"<unique first name>","sex":"male|female","temperament":"<3 adjectives>","values":"<what they care about>","talent":"<what they are good at>","quirk":"<a memorable habit or flaw>","description":"<one sentence>"}`;

export function foundingPrompt(parent, partner, count, existing = [], retried = false) {
  const already = existing.length
    ? `\n${partner.name} has already decided on these children:\n${existing.map(s => `- ${s.name} (${s.sex}): ${s.temperament}; values ${s.values}; talent ${s.talent}`).join('\n')}\nYour children must be clearly different from those, in name, temperament, values and talent, so that together all of your children cover very different kinds of people. Do NOT reuse any temperament or values words from the list above.${retried ? ' Your previous answer copied or echoed their traits; this time invent entirely different personalities (think of opposites: e.g. if they are gloomy, yours are cheerful; if they are solitary, yours are social).' : ''}`
    : '';
  return [
    { role: 'system', content: `You are ${parent.name}, one of the first two humans in a new world, with ${partner.name}. You are about to bring a new generation into the world. Your children must be truly DIFFERENT from each other in temperament, values and talents (some may even clash), so that your people will not all think alike. Use uncommon, distinct first names. Reply ONLY with JSON: {"children":[${SHEET_FORMAT}, ...]}` },
    { role: 'user', content: `Design ${count} children (${count / 2} sons and ${count / 2} daughters).${already}\nMake each character vivid and distinct.` },
  ];
}

export function childPrompt(sim, mother, father, takenNames) {
  return [
    { role: 'system', content: `You decide the character of a newborn child. Children resemble their parents in some ways and differ in others; some traits come from one parent, some are new. Reply ONLY with JSON: ${SHEET_FORMAT}` },
    { role: 'user', content: `Mother ${mother.name}: ${mother.identity}\nFather ${father.name}: ${father.identity}\nThe community's declared customs: ${sim.ledgerSummary().join(' ') || 'none yet'}\nAvoid these names: ${takenNames.join(', ')}. Create the child.` },
  ];
}
