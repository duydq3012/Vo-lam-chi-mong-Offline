const fs = require('node:fs/promises');
const path = require('node:path');
const WINDOWS = process.platform === 'win32';
// On Windows, antivirus or sync clients (OneDrive) can hold the target open for a moment: retry briefly.
async function rename(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.rename(from, to); }
    catch (error) {
      if (!WINDOWS || attempt >= 9 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}
// Single writer: captured revisions cannot overtake one another.
class Checkpoint {
  constructor(file, snapshot, { intervalMs = 1000, onError = () => {}, write = null } = {}) {
    this.write = write; this.file = file; this.snapshot = snapshot; this.onError = onError;
    this.revision = 0; this.saved = 0; this.running = null; this.lastError = null;
    this.timer = setInterval(() => { if (!this.running) this.flush().catch(onError); }, intervalMs);
    this.timer.unref();
  }
  dirty() { this.revision++; }
  async flush() {
    if (this.running) { await this.running; if (this.saved < this.revision) return this.flush(); return; }
    if (this.saved === this.revision) return;
    // Optional timing hook: onSaved(totalMs, serializeMs) after a successful write.
    const start = this.onSaved ? performance.now() : 0;
    const revision = this.revision, payload = JSON.stringify(this.snapshot());
    const serialized = this.onSaved ? performance.now() : 0;
    this.running = (async () => {
      if (this.write) { await this.write(JSON.parse(payload)); this.saved = revision; this.lastError = null; return; }
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const handle = await fs.open(this.file + '.tmp', 'w', 0o600);
      try { await handle.writeFile(payload); await handle.sync(); } finally { await handle.close(); }
      await rename(this.file + '.tmp', this.file);
      // Windows cannot fsync a directory (EPERM); NTFS makes the rename durable without it.
      if (!WINDOWS) {
        const directory = await fs.open(path.dirname(this.file),'r');
        try { await directory.sync(); } finally { await directory.close(); }
      }
      this.saved = revision; this.lastError = null;
    })();
    try { await this.running; this.onSaved?.(performance.now() - start, serialized - start); } catch (error) { this.lastError = error.code || 'save_failed'; throw error; }
    finally { this.running = null; }
  }
  async close() { clearInterval(this.timer); await this.flush(); }
}
module.exports = { Checkpoint };
