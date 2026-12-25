// Review layer for the lecture notes: a rating card at the end of each section, an overall card,
// comments on any block, and a bar with progress and an overview. Each reviewer's answers are one
// document, fb/<their id>, in the artifact's shared db; everyone reads everyone's.
{
  const main = document.getElementById('quarto-document-content');
  const LK = 'fb-week1-local';
  const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/></svg>';
  const MSG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z"/></svg>';
  const LIST = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>';

  const BLOCKS = 'p, li, figure, table, pre, blockquote, .cell, .quiz, .try-it, .steps, .callout, .graph-choice, .hook';
  const PATTERNS = [
    ['explorer', '.cell', 'the interactive graph'],
    ['choice', '.graph-choice', 'the pick-the-graph question'],
    ['tryit', '.try-it', 'the try-it exercise'],
    ['quiz', '.quiz', 'the quiz'],
    ['steps', '.steps', 'the worked steps'],
    ['callout', '.callout', 'the callout box'],
  ];
  const HELP = ['Yes', 'Partly', 'No'];

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const btn = (text, cls, html) => {
    const b = el('button', cls);
    b.type = 'button';
    if (html) b.innerHTML = html;
    if (text != null) b.append(text);
    return b;
  };
  const clone = o => JSON.parse(JSON.stringify(o));
  const when = iso => {
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const snippet = (b, n = 90) => {
    const t = (b?.textContent || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  };

  // ---- Tag every commentable block now, before the notes' own scripts change the page.
  const blockEls = new Map();
  if (main) {
    const counters = {};
    for (const b of main.querySelectorAll(BLOCKS)) {
      if (b.parentElement?.closest(BLOCKS)) continue;
      if (b.closest('#bibliography, #title-block-header, nav, header, footer, .kse-navbar')) continue;
      const sec = b.closest('section.level2')?.id || 'opening';
      counters[sec] = (counters[sec] || 0) + 1;
      const key = sec + '~' + counters[sec];
      b.dataset.fb = key;
      blockEls.set(key, b);
    }
  }

  // ---- Sections and their questions.
  const secs = [];
  if (main) {
    const hook = main.querySelector('.hook');
    if (hook && !hook.closest('section.level2'))
      secs.push({ id: 'opening', title: 'Opening', target: hook, pats: [['hook', '.hook', 'the opening hook']] });
    for (const s of main.querySelectorAll('section.level2')) {
      if (s.id === 'bibliography' || !s.id) continue;
      const h = s.querySelector('h2');
      const title = (h ? h.textContent : s.id).replace(/^\s*\d+(\.\d+)*\s+/, '').trim();
      secs.push({ id: s.id, title, target: s, pats: PATTERNS.filter(p => s.querySelector(p[1])) });
    }
  }
  for (const s of secs)
    s.qs = [
      { k: 'stars', type: 'stars', label: 'How clear is this section?' },
      { k: 'detail', type: 'choice', label: 'Level of detail', opts: ['Too little', 'About right', 'Too much'] },
      ...s.pats.map(p => ({ k: 'p_' + p[0], type: 'choice', label: `Is ${p[2]} helpful?`, opts: HELP })),
      { k: 'note', type: 'text', label: 'What would you change here?' },
    ];
  const overall = {
    id: 'overall', title: 'The notes as a whole',
    qs: [
      { k: 'stars', type: 'stars', label: 'Overall, how good are these notes?' },
      { k: 'ready', type: 'choice', label: 'Would you give them to students as they are?', opts: ['Yes', 'After edits', 'No'] },
      { k: 'length', type: 'choice', label: 'Length', opts: ['Too short', 'About right', 'Too long'] },
      { k: 'level', type: 'choice', label: 'Difficulty for first-year students', opts: ['Too easy', 'About right', 'Too hard'] },
      { k: 'reading', type: 'choice', label: 'Is reading mode (one section at a time, unlocked by checks) helpful?', opts: HELP },
      { k: 'note', type: 'text', label: 'What should change first?' },
    ],
  };

  // ---- State.
  let DB = null, U = null, me = null, mode = 'wait'; // wait | db | local | read
  let docs = new Map();
  let mine = { v: 1, sections: {}, comments: [] };
  let loaded = false, dirty = false, writing = false, saveTimer = 0;
  let team = true, editing = null, lastDeleted = null;
  const drafts = {};
  const openComposers = new Set();
  const names = {}, asked = new Set();
  try { team = localStorage.getItem('fb-team') !== '0'; } catch {}

  const view = () => {
    const m = new Map(docs);
    if (me && loaded) m.set(me, mine);
    return m;
  };
  const answer = (sid, k) => mine.sections?.[sid]?.[k];
  const setAnswer = (sid, k, v) => {
    const s = (mine.sections[sid] ||= {});
    if (v === undefined || v === '') delete s[k]; else s[k] = v;
    changed();
  };
  const nameOf = id => (id === me ? 'You' : names[id] || 'Someone');

  // ---- Status and saving.
  const bar = el('div', 'fb fb-bar');
  const st = el('span', 'fb-st', 'Connecting…');
  const status = (text, tone = '') => { st.textContent = text; st.className = 'fb-st ' + tone; };

  function changed() {
    if (mode !== 'db' && mode !== 'local') return;
    dirty = true;
    mine.updated = new Date().toISOString();
    status('Saving…');
    render();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 700);
  }
  async function flush() {
    if (writing || !dirty) return;
    dirty = false;
    writing = true;
    try {
      if (mode === 'db') await DB.doc('fb/' + me).set(clone(mine));
      else localStorage.setItem(LK, JSON.stringify(mine));
      status(mode === 'db' ? 'Saved' : 'Saved on this device only', mode === 'db' ? '' : 'warn');
    } catch (e) {
      const code = e?.code;
      if (code === 'invalid_argument' && mode === 'db') {
        readOnly('View only: you can’t save here. Ask the owner for Contributor access.');
      } else if (code === 'quota_exceeded') {
        status('The feedback store is full: not saved', 'err');
      } else {
        dirty = true;
        status('Not saved yet, retrying…', 'warn');
        setTimeout(flush, 3000);
      }
    }
    writing = false;
    if (dirty && mode !== 'read') flush();
  }
  function readOnly(msg) {
    mode = 'read';
    status(msg, 'warn');
    render();
  }

  // ---- Cards.
  const cards = [];
  function buildCard(sec, kicker) {
    const c = el('div', 'fb fb-card wait');
    c.id = 'fb-card-' + sec.id;
    const head = el('div');
    head.append(el('div', 'fb-kicker', kicker), el('h4', null, sec.title));
    c.append(head);
    const refs = [];
    for (const q of sec.qs) {
      const box = el('div', 'fb-q');
      box.append(el('span', null, q.label));
      const r = { q, box, team: el('div', 'fb-team') };
      if (q.type === 'stars') {
        const row = el('div', 'fb-stars');
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', q.label);
        r.btns = [1, 2, 3, 4, 5].map(n => {
          const b = btn(null, null, STAR);
          b.setAttribute('aria-label', n + (n === 1 ? ' star' : ' stars'));
          b.onclick = () => setAnswer(sec.id, q.k, answer(sec.id, q.k) === n ? undefined : n);
          row.append(b);
          return b;
        });
        box.append(row);
      } else if (q.type === 'choice') {
        const row = el('div', 'fb-opts');
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', q.label);
        r.btns = q.opts.map(o => {
          const b = btn(o);
          b.onclick = () => setAnswer(sec.id, q.k, answer(sec.id, q.k) === o ? undefined : o);
          row.append(b);
          return b;
        });
        box.append(row);
      } else {
        const t = el('textarea');
        t.id = 'fb-' + sec.id + '-' + q.k;
        t.rows = 2;
        t.setAttribute('aria-label', q.label);
        t.placeholder = 'Optional. Saved as you type.';
        t.oninput = () => setAnswer(sec.id, q.k, t.value.slice(0, 4000));
        r.input = t;
        r.others = el('div', 'fb-others');
        box.append(t, r.others);
      }
      box.append(r.team);
      c.append(box);
      refs.push(r);
    }
    cards.push({ sec, c, refs });
    return c;
  }

  function renderCard({ sec, c, refs }) {
    c.classList.toggle('wait', !loaded && mode !== 'local');
    const all = [...view().entries()];
    const can = mode === 'db' || mode === 'local';
    for (const r of refs) {
      const v = answer(sec.id, r.q.k);
      const vals = all.map(([id, d]) => [id, d?.sections?.[sec.id]?.[r.q.k]]).filter(([, x]) => x !== undefined && x !== '');
      if (r.q.type === 'stars') {
        r.btns.forEach((b, i) => {
          b.classList.toggle('on', (v || 0) > i);
          b.setAttribute('aria-pressed', String(v === i + 1));
          b.disabled = !can;
        });
        const nums = vals.map(([, x]) => +x).filter(x => x >= 1 && x <= 5);
        r.team.textContent = team && nums.length
          ? `Everyone: ${(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1)} average from ${nums.length} ${nums.length === 1 ? 'rating' : 'ratings'}`
          : '';
      } else if (r.q.type === 'choice') {
        r.btns.forEach((b, i) => {
          b.classList.toggle('on', v === r.q.opts[i]);
          b.setAttribute('aria-pressed', String(v === r.q.opts[i]));
          b.disabled = !can;
        });
        r.team.textContent = team && vals.length
          ? 'Everyone: ' + r.q.opts.map(o => `${o} ${vals.filter(([, x]) => x === o).length}`).join(' · ')
          : '';
      } else {
        if (document.activeElement !== r.input) r.input.value = v || '';
        r.input.disabled = !can;
        r.others.replaceChildren(...(team ? vals.filter(([id]) => id !== me) : []).map(([id, x]) => {
          const n = el('div', 'fb-note');
          n.append(el('b', null, nameOf(id) + ': '), String(x));
          return n;
        }));
      }
    }
  }

  // ---- Comments on blocks.
  const threads = new Map();
  const allComments = () => {
    const out = [];
    for (const [uid, d] of view()) for (const c of d?.comments || []) if (c && c.id && c.b) out.push({ ...c, uid });
    return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  };
  function thread(key) {
    let t = threads.get(key);
    if (t) return t;
    const b = blockEls.get(key);
    if (!b) return null;
    t = { box: el('div', 'fb fb-thread'), list: el('div'), comp: el('div') };
    t.list.style.display = 'contents';
    t.comp.style.display = 'contents';
    t.box.append(t.list, t.comp);
    t.box.hidden = true;
    if (b.tagName === 'LI') b.append(t.box); else b.after(t.box);
    threads.set(key, t);
    return t;
  }
  function commentEl(c, inPanel) {
    const w = el('div', 'fb-c');
    const meta = el('div', 'fb-meta');
    meta.append(el('b', null, nameOf(c.uid)), el('span', null, when(c.at) + (c.ed ? ' · edited' : '')));
    const own = c.uid === me && (mode === 'db' || mode === 'local');
    if (inPanel || own) {
      const acts = el('span', 'acts');
      if (inPanel) {
        const j = btn('Show', 'ghost');
        j.onclick = () => jump(blockEls.get(c.b));
        acts.append(j);
      }
      if (own && !inPanel) {
        const e = btn('Edit', 'ghost');
        e.onclick = () => { editing = { id: c.id, text: c.t }; render(); document.getElementById('fb-edit-' + c.id)?.focus(); };
        const d = btn('Delete', 'ghost');
        d.onclick = () => removeComment(c.id);
        acts.append(e, d);
      }
      meta.append(acts);
    }
    w.append(meta);
    if (inPanel && !c.q) w.append(el('div', 'fb-quote', snippet(blockEls.get(c.b), 80) || 'On a block that is no longer on the page'));
    if (c.q) w.append(el('div', 'fb-quote', '“' + c.q + '”'));
    if (!inPanel && editing?.id === c.id) {
      const t = el('textarea');
      t.id = 'fb-edit-' + c.id;
      t.value = editing.text;
      t.setAttribute('aria-label', 'Edit comment');
      t.oninput = () => { editing.text = t.value; };
      const row = el('div', 'fb-row');
      const s = btn('Save', 'on');
      s.onclick = () => {
        const x = mine.comments.find(m => m.id === c.id);
        const txt = t.value.trim().slice(0, 4000);
        if (x && txt) { x.t = txt; x.ed = new Date().toISOString(); }
        editing = null;
        changed();
      };
      const k = btn('Cancel', 'ghost');
      k.onclick = () => { editing = null; render(); };
      row.append(s, k);
      w.append(t, row);
    } else {
      w.append(el('div', 'fb-text', c.t));
    }
    return w;
  }
  function composer(key, t) {
    const d = drafts[key] ||= { text: '', q: '' };
    const box = el('div', 'fb-c');
    if (d.q) box.append(el('div', 'fb-quote', '“' + d.q + '”'));
    const ta = el('textarea');
    ta.id = 'fb-new-' + key;
    ta.value = d.text;
    ta.placeholder = 'Your comment on this part';
    ta.setAttribute('aria-label', 'New comment');
    ta.oninput = () => { d.text = ta.value; };
    ta.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) post.click(); if (e.key === 'Escape') cancel.click(); };
    const row = el('div', 'fb-row');
    const post = btn('Add comment', 'on');
    post.onclick = () => {
      const text = ta.value.trim().slice(0, 4000);
      if (!text) { ta.focus(); return; }
      mine.comments.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), b: key, q: d.q || '', t: text, at: new Date().toISOString() });
      delete drafts[key];
      openComposers.delete(key);
      changed();
    };
    const cancel = btn('Cancel', 'ghost');
    cancel.onclick = () => { delete drafts[key]; openComposers.delete(key); render(); };
    row.append(post, cancel);
    box.append(ta, row);
    t.comp.replaceChildren(box);
  }
  function removeComment(id) {
    const i = mine.comments.findIndex(c => c.id === id);
    if (i < 0) return;
    lastDeleted = { c: mine.comments[i], i };
    mine.comments.splice(i, 1);
    changed();
    showUndo();
  }
  const undo = btn('Undo delete');
  undo.hidden = true;
  let undoTimer = 0;
  function showUndo() {
    undo.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undo.hidden = true; lastDeleted = null; }, 8000);
  }
  undo.onclick = () => {
    if (lastDeleted) { mine.comments.splice(lastDeleted.i, 0, lastDeleted.c); lastDeleted = null; changed(); }
    undo.hidden = true;
  };

  function renderThreads() {
    const by = new Map();
    for (const c of allComments()) (by.get(c.b) || by.set(c.b, []).get(c.b)).push(c);
    const keys = new Set([...by.keys(), ...openComposers, ...threads.keys()]);
    for (const key of keys) {
      const list = by.get(key) || [];
      const open = openComposers.has(key);
      const b = blockEls.get(key);
      b?.classList.toggle('fb-has', list.length > 0);
      if (!list.length && !open && !threads.has(key)) continue;
      const t = thread(key);
      if (!t) continue;
      t.box.hidden = !list.length && !open;
      if (!t.list.contains(document.activeElement)) t.list.replaceChildren(...list.map(c => commentEl(c, false)));
      if (open) { if (!t.comp.firstChild) composer(key, t); } else t.comp.replaceChildren();
    }
  }

  // ---- The floating Comment button.
  const add = btn(null, 'fb-add', MSG);
  add.append('Comment');
  add.hidden = true;
  add.setAttribute('aria-label', 'Comment on this part');
  let target = null, quote = '';
  const place = (b, rect) => {
    target = b;
    const r = rect || b.getBoundingClientRect();
    add.hidden = false;
    const w = add.offsetWidth || 110;
    const right = rect ? r.right : b.getBoundingClientRect().right;
    const x = Math.min(right + 10, document.documentElement.clientWidth - w - 8);
    add.style.left = (x + scrollX) + 'px';
    add.style.top = ((rect ? r.bottom + 6 : r.top) + scrollY) + 'px';
  };
  if (main) {
    main.addEventListener('mouseover', e => {
      if (e.target.closest('.fb')) return;
      const b = e.target.closest('[data-fb]');
      if (b && b !== target && !hasSel()) { quote = ''; place(b); }
    });
    main.addEventListener('pointerup', e => {
      if (e.pointerType !== 'touch' || e.target.closest('.fb')) return;
      const b = e.target.closest('[data-fb]');
      if (b) { quote = ''; place(b); }
    });
  }
  const hasSel = () => { const s = getSelection(); return s && !s.isCollapsed && s.toString().trim(); };
  document.addEventListener('selectionchange', () => {
    const s = getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return;
    const node = s.anchorNode?.nodeType === 1 ? s.anchorNode : s.anchorNode?.parentElement;
    const b = node?.closest?.('[data-fb]');
    if (!b || node.closest('.fb')) return;
    const text = s.toString().replace(/\s+/g, ' ').trim();
    if (!text) return;
    quote = text.length > 200 ? text.slice(0, 199) + '…' : text;
    place(b, s.getRangeAt(0).getBoundingClientRect());
  });
  add.addEventListener('pointerdown', e => e.preventDefault());
  add.onclick = () => {
    if (!target) return;
    if (mode !== 'db' && mode !== 'local') { status(mode === 'read' ? st.textContent : 'Still loading saved feedback…', 'warn'); return; }
    const key = target.dataset.fb;
    const d = drafts[key] ||= { text: '', q: '' };
    if (quote) d.q = quote;
    openComposers.add(key);
    const t = thread(key);
    if (t) t.comp.replaceChildren();
    render();
    add.hidden = true;
    quote = '';
    getSelection()?.removeAllRanges();
    document.getElementById('fb-new-' + key)?.focus();
  };

  // ---- Bar and overview panel.
  const prog = btn(null);
  const comBtn = btn(null, null, MSG);
  const comCount = el('span', null, '0');
  comBtn.append(comCount);
  const teamBtn = btn('Everyone’s answers');
  const ovBtn = btn(null, null, LIST);
  ovBtn.append(el('span', 'lbl', 'Overview'));
  prog.onclick = () => {
    const next = secs.find(s => !answer(s.id, 'stars')) || overall;
    goTo(next.id);
  };
  prog.title = 'Go to the next section you haven’t rated';
  teamBtn.onclick = () => {
    team = !team;
    try { localStorage.setItem('fb-team', team ? '1' : '0'); } catch {}
    render();
  };
  const panel = el('aside', 'fb fb-panel');
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Feedback overview');
  const ph = el('header');
  const close = btn('Close', 'ghost');
  ph.append(el('h3', null, 'Feedback overview'), close);
  const pbody = el('div', 'body');
  panel.append(ph, pbody);
  const openPanel = () => { panel.hidden = false; ovBtn.classList.add('on'); renderPanel(); close.focus(); };
  const closePanel = () => { panel.hidden = true; ovBtn.classList.remove('on'); };
  ovBtn.onclick = () => (panel.hidden ? openPanel() : closePanel());
  comBtn.onclick = () => { openPanel(); document.getElementById('fb-all-comments')?.scrollIntoView(); };
  close.onclick = closePanel;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) closePanel(); });
  const rateBtn = btn('Rate section', 'fb-rate');
  rateBtn.onclick = () => { const o = float.classList.toggle('open'); rateBtn.classList.toggle('on', o); };
  bar.append(st, prog, rateBtn, comBtn, teamBtn, ovBtn, undo);

  function renderBar() {
    const rated = secs.filter(s => answer(s.id, 'stars')).length;
    prog.textContent = `${rated}/${secs.length} rated`;
    const n = allComments().length;
    comCount.textContent = String(n);
    comBtn.setAttribute('aria-label', n + ' comments');
    teamBtn.classList.toggle('on', team);
    teamBtn.setAttribute('aria-pressed', String(team));
  }

  function renderPanel() {
    if (panel.hidden) return;
    const all = [...view().entries()];
    const comments = allComments();
    const sum = el('div');
    sum.append(el('h5', null, `Ratings · ${all.filter(([, d]) => Object.keys(d?.sections || {}).length).length} reviewers`));
    const grid = el('div', 'fb-sum');
    grid.append(el('span', 'h', 'Section'), el('span', 'h n', 'You'), el('span', 'h n', 'Everyone'));
    for (const s of [...secs, overall]) {
      const b = btn(s.title);
      b.onclick = () => { closePanelOnSmall(); goTo(s.id); };
      const nums = all.map(([, d]) => +d?.sections?.[s.id]?.stars).filter(x => x >= 1 && x <= 5);
      const c = comments.filter(x => x.b.startsWith(s.id + '~')).length;
      grid.append(
        b,
        el('span', 'n', answer(s.id, 'stars') ? answer(s.id, 'stars') + ' ★' : '–'),
        el('span', 'n', (nums.length ? (nums.reduce((a, x) => a + x, 0) / nums.length).toFixed(1) + ' ★ (' + nums.length + ')' : '–') + (c ? ` · ${c} ${c === 1 ? 'comment' : 'comments'}` : '')),
      );
    }
    sum.append(grid);
    const cl = el('div');
    cl.id = 'fb-all-comments';
    cl.append(el('h5', null, `Comments · ${comments.length}`));
    const list = el('div', 'fb-list');
    const order = new Map([...blockEls.keys()].map((k, i) => [k, i]));
    const sorted = [...comments].sort((a, b) => (order.get(a.b) ?? 1e9) - (order.get(b.b) ?? 1e9));
    if (!sorted.length) list.append(el('p', 'fb-empty', 'No comments yet. Hover any paragraph, graph or quiz in the notes and press Comment, or select text first to quote it.'));
    for (const c of sorted) list.append(commentEl(c, true));
    cl.append(list);
    pbody.replaceChildren(sum, cl);
  }
  const closePanelOnSmall = () => { if (innerWidth < 900) closePanel(); };

  function jump(target) {
    if (!target) return;
    if (innerWidth < 900) closePanel();
    target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    target.classList.remove('fb-flash');
    void target.offsetWidth;
    target.classList.add('fb-flash');
  }

  // ---- Names of reviewers.
  function wantNames() {
    if (!U?.profiles) return;
    const ids = [...view().keys()].filter(id => id !== me && !asked.has(id));
    if (!ids.length) return;
    ids.forEach(id => asked.add(id));
    U.profiles(ids).then(ps => {
      for (const id of ids) names[id] = ps?.[id]?.name || 'Someone';
      render();
    }).catch(() => {});
  }

  // ---- The floating panel: the card of the section in view, a section outline, and (off claude.ai) sending.
  const float = el('aside', 'fb fb-float');
  float.setAttribute('aria-label', 'Rate the section you are reading');
  const fhead = el('div', 'fb-fhead');
  const fkick = el('div', 'fb-kicker');
  const steps = el('div', 'fb-steps');
  const fcards = el('div', 'fb-cards');
  const ffoot = el('div', 'fb-ffoot');
  const prevB = btn('Previous', 'ghost');
  const nextB = btn('Next section', 'ghost');
  const send = el('div', 'fb-send');
  ffoot.append(el('div', 'fb-row fb-nav'), send);
  ffoot.firstChild.append(prevB, nextB);
  fhead.append(fkick, steps);
  float.append(fhead, fcards, ffoot);
  const order = () => [...secs, overall];
  let active = null, pendingActive = null;

  function setActive(id, force) {
    if (!id || (id === active && !force)) return;
    const ae = document.activeElement;
    if (!force && ae && fcards.contains(ae) && ae.tagName === 'TEXTAREA') { pendingActive = id; return; }
    pendingActive = null;
    active = id;
    const list = order();
    const i = list.findIndex(s => s.id === id);
    for (const c of cards) c.c.hidden = c.sec.id !== id;
    for (const s of secs) s.target?.classList.toggle('fb-active', s.id === id);
    fkick.textContent = id === 'overall' ? 'Your feedback · the whole lecture' : `Your feedback · section ${i + 1} of ${secs.length}`;
    prevB.disabled = i <= 0;
    nextB.disabled = i >= list.length - 1;
    nextB.textContent = i === list.length - 2 ? 'Overall rating' : 'Next section';
    renderSteps();
    fcards.scrollTop = 0;
  }
  fcards.addEventListener('focusout', () => setTimeout(() => {
    if (pendingActive && !fcards.contains(document.activeElement)) setActive(pendingActive);
  }, 0));
  const targetOf = id => id === 'overall'
    ? (main.querySelector('#bibliography') || document.querySelector('.kse-footer') || main.lastElementChild)
    : secs.find(s => s.id === id)?.target;
  function goTo(id) {
    setActive(id, true);
    jump(targetOf(id));
  }
  prevB.onclick = () => { const l = order(), i = l.findIndex(s => s.id === active); if (i > 0) goTo(l[i - 1].id); };
  nextB.onclick = () => { const l = order(), i = l.findIndex(s => s.id === active); if (i < l.length - 1) goTo(l[i + 1].id); };

  function renderSteps() {
    const list = order();
    if (steps.childElementCount !== list.length)
      steps.replaceChildren(...list.map((s, i) => {
        const b = btn(s.id === 'overall' ? '★' : String(i + 1));
        b.title = s.title;
        b.onclick = () => goTo(s.id);
        return b;
      }));
    list.forEach((s, i) => {
      const b = steps.children[i];
      const done = !!answer(s.id, 'stars');
      b.classList.toggle('done', done);
      b.classList.toggle('cur', s.id === active);
      b.setAttribute('aria-label', `${s.title}${done ? ', rated' : ''}`);
      if (s.id === active) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    });
  }

  // Off claude.ai there is no shared store: answers stay in this browser, and are sent as a GitHub issue.
  const ISSUES = 'https://github.com/1butenko/math101-lecture-notes/issues/new';
  function asMarkdown() {
    const out = ['Feedback on the Week 1 notes (MATH101).', ''];
    for (const s of order()) {
      const a = mine.sections?.[s.id];
      if (!a || !Object.keys(a).length) continue;
      out.push('### ' + s.title);
      for (const q of s.qs) {
        const v = a[q.k];
        if (v === undefined || v === '') continue;
        if (q.type === 'stars') out.push(`- ${q.label} ${'★'.repeat(v)}${'☆'.repeat(5 - v)} (${v}/5)`);
        else if (q.type === 'choice') out.push(`- ${q.label} **${v}**`);
        else out.push(`- ${q.label}`, ...String(v).split('\n').map(l => '  > ' + l));
      }
      out.push('');
    }
    const cs = mine.comments || [];
    if (cs.length) {
      out.push('### Comments in the text');
      for (const c of cs) {
        const sec = order().find(s => c.b.startsWith(s.id + '~'));
        out.push(`- **${sec ? sec.title : 'Notes'}**, on “${c.q || snippet(blockEls.get(c.b), 80)}”`, ...String(c.t).split('\n').map(l => '  > ' + l));
      }
    }
    return out.join('\n');
  }
  const issueB = btn('Send as GitHub issue', 'on');
  const copyB = btn('Copy as text');
  const dlB = btn('Download (JSON)', 'ghost');
  const sendNote = el('div', 'fb-team');
  send.append(el('div', 'fb-kicker', 'When you’re done'), el('div', 'fb-row'), sendNote);
  send.children[1].append(issueB, copyB, dlB);
  send.hidden = true;
  const empty = () => !Object.keys(mine.sections || {}).length && !(mine.comments || []).length;
  issueB.onclick = async () => {
    if (empty()) { sendNote.textContent = 'Rate a section or add a comment first.'; return; }
    const body = asMarkdown();
    const title = 'Feedback: Week 1 notes';
    let url = `${ISSUES}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    if (url.length > 7000) {
      try { await navigator.clipboard.writeText(body); } catch {}
      url = `${ISSUES}?title=${encodeURIComponent(title)}&body=${encodeURIComponent('(Paste the feedback copied from the page here.)')}`;
      sendNote.textContent = 'Your feedback is long, so it was copied: paste it into the issue.';
    } else sendNote.textContent = 'GitHub opens with your feedback filled in. Press Submit there.';
    window.open(url, '_blank', 'noopener');
  };
  copyB.onclick = async () => {
    try { await navigator.clipboard.writeText(asMarkdown()); sendNote.textContent = 'Copied. Paste it into an email or chat.'; }
    catch { sendNote.textContent = 'Copy was blocked by the browser.'; }
  };
  dlB.onclick = () => {
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(mine, null, 2)], { type: 'application/json' }));
    a.download = 'week1-feedback.json';
    document.body.append(a);
    a.click();
    a.remove();
  };

  function render() {
    cards.forEach(renderCard);
    renderThreads();
    renderBar();
    renderPanel();
    renderSteps();
    send.hidden = mode !== 'local';
    teamBtn.hidden = mode === 'local';
    wantNames();
  }

  // ---- Build the page.
  const introP = [el('p'), el('p')];
  function setIntro() {
    introP[0].textContent = 'Review mode. The panel on the right shows the questions for the section you are reading. Comment on any paragraph, graph or quiz: hover it (or tap it) and press Comment, or select text first to quote it.';
    introP[1].textContent = mode === 'local'
      ? 'Your answers are kept in this browser as you go. When you’re done, press “Send as GitHub issue” at the bottom of the panel.'
      : 'Everything saves as you go, under your name, and everyone who opens this page sees the ratings and comments. You can change or delete yours at any time.';
  }
  if (main) {
    const intro = el('div', 'fb fb-intro');
    intro.append(...introP);
    setIntro();
    const titleBlock = main.querySelector('#title-block-header');
    if (titleBlock && titleBlock.parentElement === main) titleBlock.after(intro); else main.prepend(intro);
    for (const s of order()) fcards.append(buildCard(s, ''));
    for (const c of cards) c.c.querySelector('.fb-kicker')?.remove();
    document.body.append(add, float, bar, panel);
    document.body.classList.add('fb-on');
    render();
    setActive(secs[0]?.id || 'overall', true);

    // Follow the reader: the section crossing a band near the top of the screen is the active one.
    const byEl = new Map(secs.filter(s => s.target).map(s => [s.target, s.id]));
    const spy = new IntersectionObserver(es => {
      for (const e of es) if (e.isIntersecting && byEl.has(e.target)) setActive(byEl.get(e.target));
    }, { rootMargin: '-30% 0px -65% 0px' });
    byEl.forEach((_, t) => spy.observe(t));
    const end = targetOf('overall');
    const spyEnd = new IntersectionObserver(es => {
      for (const e of es) if (e.isIntersecting) setActive('overall');
    }, { rootMargin: '0px 0px -40% 0px' });
    if (end) spyEnd.observe(end);
  }

  // ---- Keep unsent comment drafts across a page update.
  const hot = window.claude?.hot;
  hot?.snapshot?.(() => ({ drafts, open: [...openComposers] }));
  hot?.ready?.(d => {
    if (!d) return;
    Object.assign(drafts, d.drafts || {});
    (d.open || []).forEach(k => openComposers.add(k));
    render();
  });

  // ---- Connect to the shared store.
  function localMode(msg) {
    mode = 'local';
    me = 'local';
    try { const s = JSON.parse(localStorage.getItem(LK) || 'null'); if (s) mine = s; } catch {}
    mine.sections ||= {}; mine.comments ||= [];
    loaded = true;
    status(msg || 'Saved on this device only', 'warn');
    setIntro();
    render();
  }
  (async () => {
    if (!window.claude?.use) { localMode('Saved in this browser'); return; }
    const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
    U = user;
    if (!db) { localMode('Sign in to share feedback: saved on this device only'); return; }
    DB = db;
    try { me = user ? await user.id() : null; } catch { me = null; }
    const timer = setTimeout(() => status('Can’t reach saved feedback yet', 'warn'), 10000);
    db.collection('fb').onSnapshot(snap => {
      docs = new Map(snap.docs.filter(d => d.exists).map(d => [d.id, d.data()]));
      if (!snap.metadata.fromCache) {
        clearTimeout(timer);
        const remote = me ? docs.get(me) : null;
        if (!loaded) {
          loaded = true;
          if (remote) mine = clone(remote);
          mine.sections ||= {}; mine.comments ||= [];
          if (me) { mode = 'db'; status(remote ? 'Saved' : 'Ready'); setIntro(); }
          else readOnly('View only: sign in to add feedback');
        } else if (remote && !dirty && !writing && remote.updated !== mine.updated && !editing) {
          mine = clone(remote);
          mine.sections ||= {}; mine.comments ||= [];
        }
      }
      render();
    }, () => {
      clearTimeout(timer);
      status('Feedback can’t be loaded right now', 'err');
    });
  })();
}
