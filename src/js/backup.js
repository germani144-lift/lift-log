/* Backups. Export & import: save exercises, plans and/or history to a JSON file, or a full backup; import adds
   a file's ticked parts to what's here (validated field by field). Automatic: a few seconds after each change,
   a full backup is saved to a private GitHub repo, and Restore there replaces everything with it. */

function lastBackupTime() {
  try {
    return +localStorage.getItem(LS_PREFIX + 'lb') || 0;
  } catch {
    return 0;
  }
}
/* ---------- export ----------
   Parts: 'exercises', 'templates' (plans) and 'sets' (history, with the tested 1RMs in pr_history).
   A full backup is all three plus bodyweight and height. A partial file always carries the exercises its
   plans and history use (to know what they are), and leaves out the other stores entirely, so an older
   version of the app, whose import replaces everything, refuses it instead of wiping data. */
const STORES = ['exercises', 'templates', 'pr_history', 'sets'];
const PART_NAMES = { exercises: 'exercises', templates: 'plans', sets: 'history' };

async function buildExport(parts, full = false) {
  const d = { app: 'liftlog', v: 1, t: Date.now(), parts: [...parts] };
  if (parts.has('templates')) d.templates = await getAll('templates');
  if (parts.has('sets')) {
    d.sets = await getAll('sets');
    d.pr_history = await getAll('pr_history');
  }
  const used = new Set([
    ...(d.templates || []).flatMap(t => (t.days || []).flatMap(y => (y.items || []).map(i => i.exId))),
    ...(d.sets || []).map(s => s.exId),
    ...(d.pr_history || []).map(p => p.exId),
  ]);
  d.exercises = (await getAll('exercises')).filter(e => parts.has('exercises') || used.has(e.id));
  if (full) {
    d.bw = bodyweight() || undefined;
    d.ht = height() || undefined;
  }
  return d;
}

async function exportData(parts, full = false) {
  if (!parts.size) return toast('Tick at least one thing to export');
  const d = await buildExport(parts, full),
    what = full ? '' : '-' + [...parts].map(p => PART_NAMES[p]).join('-'),
    name = `liftlog${what}-${new Date().toISOString().slice(0, 10)}.json`,
    f = new File([JSON.stringify(d)], name, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f] });
    else throw 0;
  } catch (e) {
    if (e && e.name == 'AbortError') return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = name;
    a.click();
  }
  if (full)
    try {
      localStorage.setItem(LS_PREFIX + 'lb', Date.now());
    } catch {}
  toast(full ? 'Backup exported' : 'Exported');
  render();
}
// The parts ticked in Settings → Export & import.
const tickedParts = () => new Set([...document.querySelectorAll('[data-x]:checked')].map(c => c.dataset.x));
/* ---------- import validation: rebuild every record from known fields only ---------- */
function sanitizeBackup(d) {
  const num = (x, k) => {
      if (typeof x != 'number' || !isFinite(x)) throw new Error('bad ' + k);
      return x;
    },
    opt = x => (typeof x == 'number' && isFinite(x) ? x : undefined),
    str = (x, k) => {
      if (typeof x != 'string' || x.length > 200) throw new Error('bad ' + k);
      return x;
    },
    arr = (o, n, max = 2e5) => {
      if (o[n] === undefined && o === d) return []; // a part left out of a partial export
      if (!Array.isArray(o[n]) || o[n].length > max) throw new Error('bad ' + n);
      return o[n];
    };
  return {
    t: opt(d.t) ?? Date.now(),
    bw: opt(d.bw),
    ht: opt(d.ht),
    exercises: arr(d, 'exercises').map(e => {
      if (!['rir', 'pct'].includes(e.mode)) throw new Error('bad mode');
      return {
        id: num(e.id, 'id'),
        name: str(e.name, 'name'),
        mode: e.mode,
        inc: num(e.inc, 'inc'),
        lo: opt(e.lo),
        hi: opt(e.hi),
        rir: opt(e.rir),
        pb: opt(e.pb),
        wu: opt(e.wu),
        bwl: e.bwl === true ? true : undefined,
      };
    }),
    templates: arr(d, 'templates').map(t => ({
      id: num(t.id, 'id'),
      name: str(t.name, 'name'),
      weeks: opt(t.weeks),
      active: t.active === true,
      runStart: opt(t.runStart),
      days: arr(Array.isArray(t.days) ? t : { days: [{ name: 'Day 1', items: t.items }] }, 'days', 14).map(
        y => ({
          name: str(y.name, 'name'),
          items: arr(y, 'items', 200).map(i => ({
            exId: num(i.exId, 'exId'),
            n: opt(i.n),
            lo: opt(i.lo),
            hi: opt(i.hi),
            rir: opt(i.rir),
            mode: i.mode == 'pct' ? 'pct' : i.mode == 'rir' ? 'rir' : undefined,
            lines: Array.isArray(i.lines)
              ? arr(i, 'lines', 20).map(l => ({ n: opt(l.n), r: opt(l.r), p: opt(l.p) }))
              : undefined,
            rirW: Array.isArray(i.rirW) ? arr(i, 'rirW', 60).map(v => opt(v) ?? 2) : undefined,
            text: typeof i.text == 'string' ? i.text.slice(0, 2000) : undefined,
          })),
        }),
      ),
    })),
    pr_history: arr(d, 'pr_history').map(p => ({
      id: num(p.id, 'id'),
      exId: num(p.exId, 'exId'),
      w: num(p.w, 'w'),
      t: num(p.t, 't'),
      setId: opt(p.setId),
    })),
    sets: arr(d, 'sets').map(s => ({
      id: num(s.id, 'id'),
      exId: num(s.exId, 'exId'),
      sess: num(s.sess, 'sess'),
      t: num(s.t, 't'),
      w: num(s.w, 'w'),
      r: num(s.r, 'r'),
      rir: s.rir == null ? null : num(s.rir, 'rir'),
      test: s.test === true,
      wu: s.wu === true ? true : undefined,
      bw: opt(s.bw),
      wn: typeof s.wn == 'string' ? s.wn.slice(0, 100) : undefined,
      pd: typeof s.pd == 'string' && /^\d+:\d+$/.test(s.pd) ? s.pd : undefined,
    })),
  };
}
async function importData(f) {
  if (!f) return;
  let d;
  try {
    d = JSON.parse(await f.text());
    if (d.app != 'liftlog' || !Array.isArray(d.exercises)) throw 0;
  } catch {
    return toast('Not a Lift Log backup file');
  }
  await mergeBackup(d, tickedParts());
}

/* Import adds the ticked parts of a file to what's here: nothing is replaced or deleted. Exercises are
   matched by name (yours are kept as they are); plans, sets and tested 1RMs get new ids pointing at your
   exercises and plans; anything already here (same plan, same set at the same time) is skipped, so importing
   the same file twice adds nothing the second time. Bodyweight and height only fill in empty settings. */
async function mergeBackup(raw, parts) {
  let d;
  try {
    d = sanitizeBackup(raw);
  } catch (e) {
    toast('Backup file is invalid (' + e.message + '). Nothing was changed.');
    return false;
  }
  const take = {
    exercises: parts.has('exercises'),
    templates: parts.has('templates') && Array.isArray(raw.templates),
    sets: parts.has('sets') && Array.isArray(raw.sets),
  };
  if (!take.exercises && !take.templates && !take.sets) {
    toast('That file has none of the ticked parts. Nothing was changed.');
    return false;
  }
  const counts = [
    take.exercises && `${d.exercises.length} exercises`,
    take.templates && `${d.templates.length} plans`,
    take.sets && `${d.sets.length} sets`,
  ].filter(Boolean);
  if (
    !confirm(
      `Add ${counts.join(', ')} from the file of ${dateText(d.t)}? Nothing here is replaced or deleted.`,
    )
  )
    return false;

  const nameKey = s => String(s).trim().toLowerCase(),
    added = { exercises: 0, plans: 0, sets: 0 };
  let skipped = 0;

  // Exercises: the ticked ones, plus every exercise the imported plans and history use.
  const needed = new Set(take.exercises ? d.exercises.map(e => e.id) : []);
  if (take.templates) d.templates.forEach(t => t.days.forEach(y => y.items.forEach(i => needed.add(i.exId))));
  if (take.sets) [...d.sets, ...d.pr_history].forEach(s => needed.add(s.exId));
  const mine = new Map((await getAll('exercises')).map(e => [nameKey(e.name), e.id])),
    exId = new Map(); // id in the file -> id here
  for (const e of d.exercises) {
    if (!needed.has(e.id)) continue;
    let id = mine.get(nameKey(e.name));
    if (id == null) {
      const { id: _, ...rest } = e;
      id = await dbPut('exercises', rest);
      mine.set(nameKey(e.name), id);
      added.exercises++;
    }
    exId.set(e.id, id);
  }

  // Plans: added with their exercises pointing at yours; a plan identical to one of yours is skipped.
  const planId = new Map();
  if (take.templates) {
    // Compare plans in the same cleaned-up form (field order and leftovers from old versions don't matter).
    const same = t => JSON.stringify([nameKey(t.name), t.weeks, t.days]),
      myPlans = new Map();
    for (const t of await getAll('templates')) {
      let clean = t;
      try {
        clean = sanitizeBackup({ templates: [t] }).templates[0];
      } catch {}
      myPlans.set(same(clean), t.id);
    }
    for (const t of d.templates) {
      const { id: _, ...plan } = t;
      plan.days = t.days.map(y => ({
        ...y,
        items: y.items.filter(i => exId.has(i.exId)).map(i => ({ ...i, exId: exId.get(i.exId) })),
      }));
      const existing = myPlans.get(same(plan));
      if (existing != null) {
        planId.set(t.id, existing);
        skipped++;
        continue;
      }
      planId.set(t.id, await dbPut('templates', plan));
      added.plans++;
    }
  }

  // History: sets, then tested 1RMs. A set's plan link is kept only if that plan came along.
  if (take.sets) {
    const setKey = s => [s.exId, s.t, s.w, s.r].join('|'),
      have = new Set((await getAll('sets')).map(setKey)),
      setId = new Map();
    for (const s of d.sets) {
      if (!exId.has(s.exId)) continue;
      const { id: _, ...set } = s;
      set.exId = exId.get(s.exId);
      if (set.pd) {
        const [p, day] = set.pd.split(':');
        set.pd = planId.has(+p) ? `${planId.get(+p)}:${day}` : undefined;
      }
      if (have.has(setKey(set))) {
        skipped++;
        continue;
      }
      have.add(setKey(set));
      setId.set(s.id, await dbPut('sets', set));
      added.sets++;
    }
    const prKey = p => [p.exId, p.t, p.w].join('|'),
      havePr = new Set((await getAll('pr_history')).map(prKey));
    for (const p of d.pr_history) {
      if (!exId.has(p.exId)) continue;
      const { id: _, ...pr } = p;
      pr.exId = exId.get(p.exId);
      pr.setId = setId.get(p.setId);
      if (havePr.has(prKey(pr))) continue;
      havePr.add(prKey(pr));
      await dbPut('pr_history', pr);
    }
  }
  if (d.bw > 0 && !bodyweight()) lsSet('bw', d.bw);
  if (d.ht >= 100 && d.ht <= 250 && !height()) lsSet('ht', d.ht);

  await loadState();
  render();
  toast(
    `Added ${added.exercises} exercises, ${added.plans} plans, ${added.sets} sets` +
      (skipped ? ` (${skipped} already here, skipped)` : ''),
  );
  return true;
}

// Replace everything with a full backup (used by Restore from the automatic GitHub backup).
async function applyBackup(d) {
  if (!STORES.every(n => Array.isArray(d?.[n]))) {
    toast('That file is not a full backup. Nothing was changed.');
    return false;
  }
  try {
    d = sanitizeBackup(d);
  } catch (e) {
    toast('Backup file is invalid (' + e.message + '). Nothing was changed.');
    return false;
  }
  if (
    !confirm(
      `Replace ALL current data with the backup from ${dateText(d.t)}? (${d.sets.length} sets, ${d.exercises.length} exercises)`,
    )
  )
    return false;
  for (const n of STORES) {
    await request(store(n, 'readwrite').clear());
    for (const o of d[n]) await dbPut(n, o);
  }
  if (d.bw > 0) lsSet('bw', d.bw);
  if (d.ht >= 100 && d.ht <= 250) lsSet('ht', d.ht);
  workout = null;
  saveWorkout();
  state.view = null;
  draft = null;
  await loadState();
  render();
  toast('Backup restored');
  return true;
}

/* ---------- automatic backup to a private GitHub repo ---------- */
const githubConfig = () => {
  try {
    return JSON.parse(lsGet('gh') || 'null');
  } catch {
    return null;
  }
};
const githubFileUrl = g => `https://api.github.com/repos/${g.repo}/contents/liftlog-backup.json`;
const githubHeaders = (g, a = 'application/vnd.github+json') => ({
  Authorization: 'Bearer ' + g.token,
  Accept: a,
});
let backupTimer;
function markDataChanged() {
  lsSet('dirty', '1');
  clearTimeout(backupTimer);
  backupTimer = setTimeout(autoBackup, 15000);
}
let pushQueue = Promise.resolve();
const githubPush = g =>
  (pushQueue = pushQueue
    .catch(() => {})
    .then(async () => {
      try {
        return await githubPushOnce(g);
      } catch (e) {
        if (/ 409| 422/.test(e.message)) return await githubPushOnce(g);
        throw e;
      }
    }));
async function githubPushOnce(g) {
  let sha;
  const r0 = await fetch(githubFileUrl(g), { headers: githubHeaders(g), cache: 'no-store' });
  if (r0.ok) sha = (await r0.json()).sha;
  else if (r0.status != 404) throw new Error('GitHub error ' + r0.status);
  const d = { app: 'liftlog', v: 1, t: Date.now() };
  for (const n of STORES) d[n] = await getAll(n);
  d.bw = bodyweight() || undefined;
  d.ht = height() || undefined;
  const r = await fetch(githubFileUrl(g), {
    method: 'PUT',
    cache: 'no-store',
    headers: githubHeaders(g),
    body: JSON.stringify({
      message: 'Lift Log backup',
      content: btoa(unescape(encodeURIComponent(JSON.stringify(d)))),
      sha,
    }),
  });
  if (!r.ok)
    throw new Error('GitHub error ' + r.status + (r.status == 422 ? ' (stale file version, try again)' : ''));
  lsSet('lb', Date.now());
  lsSet('dirty', '0');
  lsSet('gherr', '');
}
async function githubPull(g) {
  const r = await fetch(githubFileUrl(g), {
    headers: githubHeaders(g, 'application/vnd.github.raw+json'),
    cache: 'no-store',
  });
  if (r.status == 404) return null;
  if (!r.ok) throw new Error('GitHub error ' + r.status);
  return JSON.parse(await r.text());
}
async function autoBackup() {
  const g = githubConfig();
  if (!g || !navigator.onLine || (!state.ex.length && !state.sets.length)) return;
  try {
    await githubPush(g);
  } catch (e) {
    lsSet('gherr', 'Last automatic backup failed: ' + e.message);
  }
  if (state.view?.t == 'set') render();
}
const DEFAULT_BACKUP_REPO = 'Germani144/lift-log-data';
function githubBackupCard() {
  const g = githubConfig(),
    lb = lastBackupTime(),
    er = lsGet('gherr');
  return (
    `<div class=card><b>Automatic backup (GitHub)</b>` +
    (g
      ? `<div class=m>On → ${esc(g.repo)}. Saves a few seconds after each change${lb ? '. Last backup ' + ageText(lb) : ''}.</div>${er ? `<div class=wr>${esc(er)}</div>` : ''}<div class=row><button class=b data-a=ghNow>Back up now</button><button class=b data-a=ghRestore>Restore</button><button class=b data-a=ghOff>Turn off</button></div>`
      : `<div class=m>Use a <b>private</b> repo just for backups and a fine-grained token limited to that repo with Contents: read and write. Don't use your Pages repo.</div><form id=ghf><input name=username autocomplete=username value="${esc(DEFAULT_BACKUP_REPO)}" hidden><label>Repo<input id=ghr value="${esc(DEFAULT_BACKUP_REPO)}" autocapitalize=off></label><label>Token<input id=ght name=password type=password autocomplete=current-password></label><button class="b p" type=submit>Turn on</button></form>`) +
    `</div>`
  );
}
Object.assign(actions, {
  ghSave: async () => {
    const repo = $('#ghr').value.trim(),
      token = $('#ght').value.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) return toast('Enter the repo as owner/name and a token');
    const g = { repo, token };
    try {
      const empty = !state.ex.length && !state.sets.length,
        rem = empty ? await githubPull(g) : null;
      lsSet('gh', JSON.stringify(g));
      if (rem) await applyBackup(rem);
      else if (!empty) await githubPush(g);
      toast('Automatic backup is on');
      render();
    } catch (e) {
      toast(e.message + '. Check the repo name and token permissions.');
    }
  },
  ghNow: async () => {
    try {
      await githubPush(githubConfig());
      toast('Backed up');
    } catch (e) {
      lsSet('gherr', 'Last automatic backup failed: ' + e.message);
      toast(e.message);
    }
    render();
  },
  ghRestore: async () => {
    try {
      const d = await githubPull(githubConfig());
      d ? await applyBackup(d) : toast('No backup found in that repo');
    } catch (e) {
      toast(e.message);
    }
  },
  ghOff: () => {
    lsSet('gh', '');
    render();
  },
});
addEventListener('online', () => githubConfig() && autoBackup());
