const metadataKey = "study-tutor-progress-sync-v1";

export function createProgressSync({ call, storage, records, read, write, editing, update }) {
  const entries = new Map(Object.entries(JSON.parse(storage.getItem(metadataKey) || "{}")));
  const conflicts = new Map();
  let running;
  let choosing = false;
  let timer;
  let requested = false;

  function remember(record, entry) {
    entries.set(record, entry);
    storage.setItem(metadataKey, JSON.stringify(Object.fromEntries(entries)));
  }

  function changed(record) {
    const entry = entries.get(record);
    remember(record, { ...entry, base: entry?.base ?? [], dirty: true });
    clearTimeout(timer);
    timer = setTimeout(() => void sync(), 4000);
    update("Study progress will sync to Drive…", conflicts);
  }

  const load = (record, revision) => call("study-progress?" + new URLSearchParams({ record, revision }));

  async function hash(value) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  }

  async function push(record, parents, value) {
    // A retry after a lost response uses the same id and cannot create a second version.
    const hex = (await hash([record, [...parents].sort(), value])).slice(0, 32);
    const revision = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
    await call("study-progress", { record, revision, parents, value });
    return revision;
  }

  async function reconcile() {
    const { items } = await call("study-progress");
    const heads = new Map();
    for (const item of items) {
      if (!heads.has(item.record)) heads.set(item.record, []);
      heads.get(item.record).push(item);
    }
    for (const record of new Set([...records(), ...entries.keys(), ...heads.keys()])) {
      const versions = heads.get(record) ?? [];
      let known = entries.get(record);
      const before = read(record);
      const fingerprint = await hash(before);
      if (entries.get(record) !== known) {
        requested = true;
        continue;
      }
      if (known?.dirty && known.fingerprint === fingerprint) {
        known = { ...known, dirty: false };
        remember(record, known);
      }
      if (known?.dirty || (!known && before !== null)) {
        const pending = known ?? { base: [], dirty: true };
        // Register migration before writing, so reconnect/reload can resume it.
        if (!known) remember(record, pending);
        const revision = await push(record, pending.base, before);
        const dirty = entries.get(record) !== pending;
        remember(record, { base: [revision], fingerprint, dirty });
        const others = versions.filter(item => item.revision !== revision && !pending.base.includes(item.revision));
        if (others.length) conflicts.set(record, [{ record, revision, savedAt: new Date().toISOString() }, ...others]);
        else conflicts.delete(record);
        if (dirty) requested = true;
      } else if (versions.length > 1) {
        conflicts.set(record, versions);
      } else {
        conflicts.delete(record);
        const current = versions[0];
        if (!current || known?.base.includes(current.revision) || editing(record)) continue;
        const { value } = await load(record, current.revision);
        const remoteFingerprint = await hash(value);
        if (entries.get(record) !== known || editing(record)) continue;
        write(record, value);
        remember(record, { base: [current.revision], fingerprint: remoteFingerprint });
      }
    }
  }

  function sync() {
    clearTimeout(timer);
    requested = true;
    if (choosing) return;
    if (running) return running;
    running = (async () => {
      try {
        do {
          requested = false;
          update("Syncing study progress with Drive…", conflicts);
          await reconcile();
        } while (requested);
        update(conflicts.size ? "Some study progress has more than one version." : "Study progress synced to Drive.", conflicts);
      } catch (error) {
        update("Drive sync paused. Your changes are saved in this browser. " + error.message, conflicts);
      }
    })().finally(() => { running = undefined; });
    return running;
  }

  async function choose(record, revision) {
    if (running || choosing || editing(record)) return;
    const versions = conflicts.get(record);
    if (!versions?.some(item => item.revision === revision)) return;
    const known = entries.get(record);
    if (known?.dirty) return sync();
    choosing = true;
    try {
      const { value } = await load(record, revision);
      const fingerprint = await hash(value);
      if (entries.get(record) !== known || editing(record)) return;
      const resolved = await push(record, versions.map(item => item.revision), value);
      if (entries.get(record) === known && !editing(record)) {
        write(record, value);
        remember(record, { base: [resolved], fingerprint });
      }
      requested = true;
    } catch (error) { update(error.message, conflicts); }
    finally {
      choosing = false;
      if (requested) void sync();
    }
  }

  return { changed, sync, choose };
}
