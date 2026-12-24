// Client C355 toggles sitting; S116 LOOK_SIT (7) drives its sitting animation.
module.exports = function ({ send, world, auto, allowed, notice }) {
  function stop(ws) {
    if (!ws?.role?.meditating) return;
    delete ws.role.meditating;
    sync(ws);
  }
  function sync(ws) {
    if (!ws.entity) return;
    const peers = new Set(world.observers(ws.entity));
    peers.add(ws);
    for (const peer of peers) send(peer, 116, w => {
      w.u32(ws.role.id);
      require('./appearance.cjs').write(w, ws.role);
    });
  }
  function handle(ws, id, b) {
    if (id !== 355) return false;
    if (b.length) throw Error('meditation length');
    if (!ws.ready || !ws.entity) return true;
    if (ws.role.meditating) { stop(ws); return true; }
    if (!allowed(ws)) { notice(ws, 'Không thể ngồi thiền lúc này.'); return true; }
    sit(ws);
    return true;
  }
  function sit(ws) {
    if (ws.role.meditating || !ws.ready || !ws.entity || !allowed(ws)) return false;
    auto.stop(ws);
    ws.role.meditating = true;
    sync(ws);
    return true;
  }
  return { handle, stop, sit };
};
