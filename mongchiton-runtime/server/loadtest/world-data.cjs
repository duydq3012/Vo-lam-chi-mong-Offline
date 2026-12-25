// Static world data the bots read from this checkout: scenes, collision grids, monster spawn spots,
// item kinds and quest drop sources. Loaded lazily and shared by all bots.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Grid } = require('../src/map/collision.cjs');

const ROOT = path.resolve(__dirname, '../..');
const GUARDS = new Set([2456, 2457]); // give no EXP

function createWorldData(root = ROOT) {
  const readJson = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }
    catch (error) {
      if (fallback === undefined) throw error;
      return fallback;
    }
  };
  const sceneCache = new Map(), gridCache = new Map(), spawnCache = new Map();
  const meta = new Map(readJson('resolved-data/world.json').scenes.map((s) => [s.id, s]));

  function scene(id) {
    if (!sceneCache.has(id)) sceneCache.set(id, meta.has(id) ? readJson(`resolved-data/scene/${id}.json`, null) : null);
    return sceneCache.get(id);
  }
  function grid(id) {
    if (!gridCache.has(id)) {
      const s = scene(id);
      let value = null;
      if (s) {
        const file = path.join(root, 'resolved-data/map', s.pathName + '.vmap');
        if (fs.existsSync(file)) value = new Grid(fs.readFileSync(file));
      }
      gridCache.set(id, value);
    }
    return gridCache.get(id);
  }
  function spawns(id) {
    if (!spawnCache.has(id)) {
      const g = grid(id);
      spawnCache.set(id, g ? require('../src/gameplay/monsters.cjs').spawns(id, g).filter((m) => !GUARDS.has(m.cfgId)) : []);
    }
    return spawnCache.get(id);
  }

  let drugs;
  function hpDrugs() {
    drugs ||= new Set(require('../src/gameplay/inventory.cjs').itemDefinitions.filter((d) => d.drugType === 16).map((d) => d.id));
    return drugs;
  }

  let items;
  function item(id) {
    items ||= new Map(require('../src/gameplay/inventory.cjs').itemDefinitions.map((d) => [d.id, d]));
    return items.get(id);
  }

  // The horse a wild-horse monster stands for, or 0 for an ordinary monster.
  const horseId = (scene, cfgId) => require('../src/gameplay/wild-horses.cjs').horseId(scene, cfgId) || 0;

  let storyLevels;
  // Levels the story quests ask for, to tell "waiting for a level" from "story over".
  function mainLevels() {
    storyLevels ||= [...new Set(readJson('server/data/tasks.json', []).filter((t) => t.type === 1)
      .flatMap((t) => [t.level || 0, t.endLevel || 0]))];
    return storyLevels;
  }

  let dropSources;
  // Monster cfgIds that drop a quest item: the catalog's own rule plus the publisher drop table.
  function monstersDropping(item) {
    if (!dropSources) {
      dropSources = new Map();
      const add = (id, cfg) => { if (!dropSources.has(id)) dropSources.set(id, new Set()); dropSources.get(id).add(cfg); };
      for (const task of readJson('server/data/tasks.json', []))
        for (const o of task.objectives || []) for (const cfg of o.drop?.monsters || []) add(o.id, cfg);
      const published = readJson('resolved-data/publisher/quest-drops.json', []);
      for (const q of Array.isArray(published) ? published : published.drops || []) add(q.item, q.cfgId);
    }
    return dropSources.get(item) || new Set();
  }

  return {
    scene, grid, spawns, hpDrugs, item, monstersDropping, horseId, mainLevels,
    levelLimit: (id) => meta.get(id)?.levelLimit || 0,
    isDungeon: (id) => !!meta.get(id)?.isFuben,
    sceneIds: [...meta.keys()],
  };
}

module.exports = { createWorldData };
