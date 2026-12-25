// Scenario registry and the weighted mix. A scenario is { name, run(bot) }: run() plays one online
// session and returns when it wants to log out; disconnects and stop interrupt it.
'use strict';

const scenarios = Object.fromEntries(
  ['newbie', 'farmer', 'wanderer', 'social', 'churn', 'idle', 'merchant', 'lifecycle'].map((name) => [name, require(`./${name}.cjs`)]),
);

const DEFAULT_MIX = 'newbie:35,farmer:25,wanderer:10,social:15,churn:10,idle:5';

function parseMix(text = DEFAULT_MIX) {
  const mix = text.split(',').map((part) => {
    const [name, weight] = part.split(':').map((s) => s.trim());
    if (!scenarios[name]) throw new Error(`unknown scenario "${name}" (known: ${Object.keys(scenarios).join(', ')})`);
    const value = weight === undefined ? 1 : Number(weight);
    if (!Number.isFinite(value) || value < 0) throw new Error(`bad weight for "${name}"`);
    return { name, weight: value };
  });
  if (!mix.some((m) => m.weight > 0)) throw new Error('mix has no positive weight');
  return mix;
}

// Exact proportions (largest remainder), in a seeded order.
function assign(mix, count, rng) {
  const total = mix.reduce((n, m) => n + m.weight, 0);
  const shares = mix.map((m) => ({ name: m.name, exact: (m.weight / total) * count }));
  const list = [];
  for (const s of shares) for (let i = 0; i < Math.floor(s.exact); i++) list.push(s.name);
  const rest = [...shares].sort((a, b) => (b.exact % 1) - (a.exact % 1));
  for (let i = 0; list.length < count; i++) list.push(rest[i % rest.length].name);
  return rng.shuffle(list);
}

module.exports = { scenarios, parseMix, assign, DEFAULT_MIX };
