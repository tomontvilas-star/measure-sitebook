/* Measure — Site book: pure logic (no DOM). Shared by the app and the tests. */
(function (root) {
  'use strict';

  const FIELDS = [
    { key: 'wTop', label: 'Top width', short: 'Top', group: 'w' },
    { key: 'wMid', label: 'Middle width', short: 'Middle', group: 'w' },
    { key: 'wBot', label: 'Bottom width', short: 'Bottom', group: 'w' },
    { key: 'hL', label: 'Left height', short: 'Left', group: 'h' },
    { key: 'hC', label: 'Centre height', short: 'Centre', group: 'h' },
    { key: 'hR', label: 'Right height', short: 'Right', group: 'h' },
    { key: 'aW', label: 'Width allowance', short: 'W allow', group: 'a' },
    { key: 'aH', label: 'Height allowance', short: 'H allow', group: 'a' }
  ];
  // Quick: 2 widths + 2 heights (the usual 4). Full: 3 of each for old / out-of-square openings.
  const MODES = {
    quick: { label: 'Quick', keys: ['hL', 'hR', 'wTop', 'wBot', 'aW', 'aH'] }, // asked in the order Tomas measures: left, right, top, bottom
    full: { label: 'Full check', keys: ['wTop', 'wMid', 'wBot', 'hL', 'hC', 'hR', 'aW', 'aH'] }
  };
  const keysFor = (mode) => (MODES[mode] || MODES.full).keys;
  const FIELD = Object.fromEntries(FIELDS.map((f, i) => [f.key, Object.assign({ index: i }, f)]));
  const WIDTHS = ['wTop', 'wMid', 'wBot'];
  const HEIGHTS = ['hL', 'hC', 'hR'];

  const CONTEXTS = {
    opening: { label: 'Opening', note: 'Structural opening (brick to brick, head to cill)' },
    frame: { label: 'Frame', note: 'Existing frame, outside edge to outside edge' },
    leaf: { label: 'Door leaf', note: 'Door leaf / sash itself' }
  };

  /* ---------- number words ---------- */
  const UNITS = { zero: 0, nought: 0, naught: 0, nil: 0, zéro: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, fife: 5, niner: 9 };
  // words that are only numbers when next to another number (accent / mis-hearing)
  const MAYBE = { oh: 0, o: 0, to: 2, too: 2, tu: 2, for: 4, fore: 4, free: 3, tree: 3, ate: 8, won: 1, sex: 6, sicks: 6 };
  const TEENS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, tirteen: 13, fourteen: 14, forteen: 14, fifteen: 15, fiveteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
  const TENS = { twenty: 20, twenny: 20, thirty: 30, tirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const HUNDRED = new Set(['hundred', 'hundreds', 'hundret', 'houndred', 'hunderd', 'undred']);
  const THOUSAND = new Set(['thousand', 'thousands', 'tousand', 'tausand', 'towsand', 'thousend', 'tauzand', 'k']);
  const POINT = new Set(['point', 'dot', 'comma']);
  const NUMERIC = new Set(['digit', 'unit', 'zero', 'teen', 'tens', 'hundred', 'thousand']);

  function normalize(text) {
    let s = String(text || '').toLowerCase();
    s = s.replace(/[’‘`]/g, "'").replace(/'/g, '');
    s = s.replace(/(\d),(?=\d{3}\b)/g, '$1'); // 1,200
    s = s.replace(/(\d)(mm|millimet(?:er|re)s?|mils?|cm)\b/g, '$1 $2');
    s = s.replace(/\b(mm|millimet(?:er|re)s?|millimet|mils?|mill)\b/g, ' ');
    s = s.replace(/(\d)\.(?!\d)/g, '$1');
    s = s.replace(/[-–—_/]/g, ' ');
    s = s.replace(/[^a-z0-9.\sé]/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function strictKind(t) {
    if (/^\d+(\.\d+)?$/.test(t)) return { kind: 'digit', val: Number(t), str: t };
    if (t in UNITS) return UNITS[t] === 0 ? { kind: 'zero', val: 0 } : { kind: 'unit', val: UNITS[t] };
    if (t in TEENS) return { kind: 'teen', val: TEENS[t] };
    if (t in TENS) return { kind: 'tens', val: TENS[t] };
    if (HUNDRED.has(t)) return { kind: 'hundred' };
    if (THOUSAND.has(t) && t !== 'k') return { kind: 'thousand' };
    if (POINT.has(t)) return { kind: 'point' };
    if (t === 'and') return { kind: 'and' };
    if (t === 'a') return { kind: 'a' };
    return null;
  }

  function classify(tokens) {
    const out = tokens.map(strictKind);
    const isNum = (k) => k && NUMERIC.has(k.kind);
    const isWordNum = (k) => k && NUMERIC.has(k.kind) && k.kind !== 'digit';
    for (let i = 0; i < tokens.length; i++) {
      if (out[i] || !(tokens[i] in MAYBE)) continue;
      const v = MAYBE[tokens[i]];
      const prevAnd = out[i - 1] && out[i - 1].kind === 'and' && isWordNum(out[i - 2]);
      const near = isWordNum(out[i - 1]) || isWordNum(out[i + 1]) || prevAnd || (tokens.length === 1);
      if (near) out[i] = v === 0 ? { kind: 'zero', val: 0 } : { kind: 'unit', val: v };
    }
    // "k" after a number = thousand ("1.2k" rarely, "12k" no) ; "a" only before scale words
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === 'k' && isNum(out[i - 1])) out[i] = { kind: 'thousand' };
      if (out[i] && out[i].kind === 'a') {
        const n = out[i + 1];
        out[i] = n && (n.kind === 'hundred' || n.kind === 'thousand') ? { kind: 'unit', val: 1 } : null;
      }
    }
    // "and" and "point" only glue numbers together
    for (let i = 0; i < tokens.length; i++) {
      const k = out[i];
      if (!k) continue;
      if (k.kind === 'and' && !(isNum(out[i - 1]) && isNum(out[i + 1]))) out[i] = null;
      if (k.kind === 'point' && !(isNum(out[i - 1]) && isNum(out[i + 1]))) out[i] = null;
    }
    return out;
  }

  function newChunk() { return { total: 0, current: 0, last: null, scale: false, zero: false, empty: true, digitStr: null }; }
  function chunkValue(c) { return c.total + c.current; }

  // Try to add a token to the chunk; returns false when the token must start a new chunk.
  function addToChunk(c, k) {
    const low = c.current % 100;
    if (c.zero) return false;
    switch (k.kind) {
      case 'zero':
        if (!c.empty) return false;
        c.zero = true; c.empty = false; c.last = 'zero'; return true;
      case 'digit':
        if (c.empty) { c.current = k.val; c.digitStr = k.str; c.empty = false; c.last = 'digit'; return true; }
        if ((c.last === 'thousand' || c.last === 'hundred') && k.val < (c.last === 'thousand' ? 1000 : 100) && c.current % 1000 === 0) {
          c.current += k.val; c.last = 'digit'; c.digitStr = null; return true;
        }
        return false;
      case 'unit':
        if (c.last === 'digit') return false;
        if (low === 0 || c.last === 'tens') { c.current += k.val; c.empty = false; c.last = 'unit'; c.digitStr = null; return true; }
        return false;
      case 'teen':
      case 'tens':
        if (c.last === 'digit') return false;
        if (low === 0) { c.current += k.val; c.empty = false; c.last = k.kind; c.digitStr = null; return true; }
        return false;
      case 'hundred':
        if (c.empty) { c.current = 100; c.empty = false; c.last = 'hundred'; c.scale = true; return true; }
        if (c.current > 0 && c.current < 100) { c.current *= 100; c.last = 'hundred'; c.scale = true; c.digitStr = null; return true; }
        return false;
      case 'thousand':
        if (c.total > 0) return false;
        if (c.empty) { c.total = 1000; c.empty = false; c.last = 'thousand'; c.scale = true; return true; }
        if (c.current > 0 && c.current < 1000) { c.total = c.current * 1000; c.current = 0; c.last = 'thousand'; c.scale = true; c.digitStr = null; return true; }
        return false;
      case 'and':
        return !c.empty; // glue, ignored
      default:
        return false;
    }
  }

  // Parse one run of number tokens into one or more numbers.
  function parseRun(kinds) {
    let p = kinds.findIndex((k) => k.kind === 'point');
    const intK = p >= 0 ? kinds.slice(0, p) : kinds;
    const fracK = p >= 0 ? kinds.slice(p + 1) : [];
    const chunks = [];
    let c = newChunk();
    for (const k of intK) {
      if (!addToChunk(c, k)) {
        if (!c.empty) chunks.push(c);
        c = newChunk();
        if (k.kind !== 'and') addToChunk(c, k);
      }
    }
    if (!c.empty) chunks.push(c);
    if (!chunks.length) return [];
    let nums;
    const noScale = chunks.every((x) => !x.scale);
    const small = chunks.every((x) => x.zero || chunkValue(x) < 100);
    const concat = chunks.map((x) => (x.zero ? '0' : (x.digitStr && !x.digitStr.includes('.') ? x.digitStr : String(chunkValue(x))))).join('');
    if (chunks.length > 1 && noScale && small && concat.length <= 5) nums = [Number(concat)];
    else nums = chunks.map((x) => (x.zero ? 0 : chunkValue(x)));
    if (fracK.length) {
      const digits = fracK.map((k) => (k.kind === 'digit' ? k.str : (k.kind === 'zero' ? '0' : (k.val < 10 ? String(k.val) : '')))).join('');
      if (digits) {
        const last = nums.length - 1;
        nums[last] = Number(String(Math.trunc(nums[last])) + '.' + digits);
      }
    }
    return nums;
  }

  // Find numbers with token positions
  function findNumbers(tokens, kinds) {
    const res = [];
    let i = 0;
    while (i < tokens.length) {
      if (kinds[i] && kinds[i].kind !== 'and' && kinds[i].kind !== 'point') {
        let j = i;
        while (j < tokens.length && kinds[j]) j++;
        const nums = parseRun(kinds.slice(i, j));
        nums.forEach((v) => res.push({ value: v, start: i, end: j - 1 }));
        i = j;
      } else i++;
    }
    return res;
  }

  function parseNumbers(text) {
    const tokens = normalize(text).split(' ').filter(Boolean);
    return findNumbers(tokens, classify(tokens)).map((n) => n.value);
  }

  /* ---------- field names ---------- */
  const POS = { top: 'top', tops: 'top', topp: 'top', tap: 'top', middle: 'middle', mid: 'middle', midle: 'middle', meddle: 'middle', bottom: 'bottom', bottoms: 'bottom', button: 'bottom', botton: 'bottom', bottem: 'bottom', buttom: 'bottom', left: 'left', lift: 'left', laft: 'left', right: 'right', write: 'right', rite: 'right', centre: 'centre', center: 'centre', central: 'centre', centrum: 'centre', senter: 'centre' };
  const DIM = { width: 'w', widths: 'w', with: 'w', wide: 'w', wit: 'w', whit: 'w', wid: 'w', widt: 'w', height: 'h', heights: 'h', high: 'h', hight: 'h', heigth: 'h', hite: 'h', haight: 'h' };
  const ALLOW = new Set(['allowance', 'allowances', 'allowence', 'alowance', 'allowans', 'allow', 'clearance', 'deduction', 'deduct', 'tolerance']);
  const GENERIC = { width: 'w', widths: 'w', widt: 'w', height: 'h', heights: 'h', hight: 'h', heigth: 'h', haight: 'h' };
  const POS_W = { top: 'wTop', middle: 'wMid', centre: 'wMid', bottom: 'wBot' };
  const POS_H = { left: 'hL', centre: 'hC', middle: 'hC', right: 'hR' };
  const POS_BARE = { top: 'wTop', middle: 'wMid', bottom: 'wBot', left: 'hL', centre: 'hC', right: 'hR' };

  function findNames(tokens) {
    const names = [];
    const dimAt = (i) => DIM[tokens[i]] || ((tokens[i] === 'w' || tokens[i] === 'h') ? tokens[i] : null);
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (ALLOW.has(t)) {
        // "width allowance", "allowance for height", "w allowance"
        let d = dimAt(i - 1), span = [i - 1, i];
        if (!d) { d = dimAt(i + 1) || (tokens[i + 1] === 'for' || tokens[i + 1] === 'on' || tokens[i + 1] === 'of' ? dimAt(i + 2) : null); span = [i, d ? (dimAt(i + 1) ? i + 1 : i + 2) : i]; }
        if (names.length && names[names.length - 1].end >= span[0] - 0 && names[names.length - 1].kind === 'dim') names.pop();
        names.push({ field: d === 'w' ? 'aW' : d === 'h' ? 'aH' : null, ambiguous: !d, allowance: true, start: Math.max(0, span[0]), end: span[1] });
        i = span[1];
        continue;
      }
      if (GENERIC[t] && !POS[tokens[i - 1]] && !POS[tokens[i + 1]] && !ALLOW.has(tokens[i + 1]) && !ALLOW.has(tokens[i - 1])) {
        names.push({ field: GENERIC[t], generic: true, start: i, end: i });
        continue;
      }
      if (POS[t]) {
        const p = POS[t];
        const after = dimAt(i + 1), before = dimAt(i - 1);
        const d = after || before;
        let field = null, end = i, start = i;
        if (after && ALLOW.has(tokens[i + 2])) continue; // "top width allowance" -> let allowance handle
        if (d === 'w') field = POS_W[p] || null; else if (d === 'h') field = POS_H[p] || null; else field = POS_BARE[p];
        if (after) end = i + 1; else if (before) start = i - 1;
        if (field) {
          if (names.length && names[names.length - 1].start === start) names.pop();
          names.push({ field, start, end });
        }
        i = end;
      }
    }
    return names;
  }

  /* ---------- commands and yes/no ---------- */
  const CMD = [
    ['repeat', /\b(repeat|again|say again|pardon|what|come again)\b/],
    ['pause', /\b(stop|pause|wait|hold on|cancel|quiet|shut up|finish|enough)\b/],
    ['skip', /\b(skip|next|pass|later)\b/],
    ['back', /\b(back|previous|go back)\b/]
  ];
  const YES = /\b(yes|yess|yeah|yea|yep|yup|ya|yah|yas|jess|jes|ja|aye|correct|right|ok|okay|okey|good|confirm|confirmed|sure|perfect|exactly|affirmative|taip|tak|thats it|spot on|lovely|grand|fine|true|save|saved)\b/;
  const NO = /\b(no|nope|nah|naw|wrong|incorrect|not|negative|ne|nein|nie|change|false)\b/;

  function findCommand(s) {
    for (const [name, re] of CMD) if (re.test(s)) return name;
    return null;
  }

  /**
   * Parse a phrase spoken while asking for a value.
   * ctx.field = field the user is currently on.
   * returns { items:[{field,value}], command, ambiguous, numbers }
   */
  function parseUtterance(text, ctx) {
    ctx = ctx || {};
    const s = normalize(text);
    const tokens = s.split(' ').filter(Boolean);
    const kinds = classify(tokens);
    const nums = findNumbers(tokens, kinds);
    const names = findNames(tokens);
    const items = [];
    let ambiguous = false;
    const used = new Set();
    const mode = ctx.mode || 'full';
    const keys = keysFor(mode);
    const curGroup = ctx.field ? FIELD[ctx.field].group : null;
    const fit = (field) => {
      if (!field) return null;
      if (field === 'w' || field === 'h') return curGroup === field ? ctx.field : null; // bare "width 1200": only the width you are on
      return keys.includes(field) ? field : null;                                    // e.g. "middle" is not on a Quick sheet
    };
    names.forEach((n, ni) => {
      const limit = ni + 1 < names.length ? names[ni + 1].start : Infinity;
      const num = nums.find((x, xi) => !used.has(xi) && x.start > n.end && x.start < limit);
      if (!num) return;
      used.add(nums.indexOf(num));
      let field = fit(n.field);
      if (!field && n.generic) { ambiguous = true; return; }
      if (!field && n.allowance) {
        if (ctx.field === 'aW' || ctx.field === 'aH') field = ctx.field;
        else { ambiguous = true; return; }
      }
      if (!field) { ambiguous = true; return; }
      items.push({ field, value: num.value, named: true });
    });
    const unnamed = nums.filter((x, xi) => !used.has(xi));
    // unnamed numbers spoken before any name, or with no names at all
    const firstName = names.length ? names[0].start : Infinity;
    const lead = unnamed.filter((x) => x.start < firstName);
    if (lead.length && ctx.field && keys.includes(ctx.field)) {
      let idx = keys.indexOf(ctx.field);
      const taken = new Set(items.map((x) => x.field));
      lead.forEach((x) => {
        while (idx < keys.length && taken.has(keys[idx])) idx++;
        if (idx < keys.length) { items.unshift({ field: keys[idx], value: x.value, named: false }); taken.add(keys[idx]); idx++; }
      });
      items.sort((a, b) => keys.indexOf(a.field) - keys.indexOf(b.field));
    }
    // later names replace earlier ones for the same field (last said wins)
    const byField = new Map();
    items.forEach((x) => byField.set(x.field, x));
    const finalItems = Array.from(byField.values());
    const command = nums.length ? null : findCommand(s);
    return { items: finalItems, command, ambiguous, numbers: nums.map((n) => n.value), text: s };
  }

  /**
   * Parse a reply to "Top width, 1200 millimetres. Correct?"
   * returns {intent:'yes'|'no'|'correct'|'named'|'command'|'unclear', value, items, command}
   */
  function parseConfirm(text, pending) {
    const s = normalize(text);
    const u = parseUtterance(text, { field: pending && pending.field, mode: pending && pending.mode });
    if (/\b(not sure|dont know|no idea|maybe|hang on)\b/.test(s)) return { intent: 'unclear' };
    const yes = YES.test(s) && !/\bnot (right|correct)\b/.test(s);
    const no = NO.test(s);
    if (u.numbers.length) {
      const named = u.items.filter((x) => x.named);
      const others = named.filter((x) => x.field !== pending.field);
      if (others.length) return { intent: 'named', items: u.items };
      const value = (named[0] || u.items[0] || { value: u.numbers[0] }).value;
      if (yes && !no && value === pending.value) return { intent: 'yes' };
      return { intent: 'correct', value };
    }
    if (yes && !no) return { intent: 'yes' };
    if (no && !yes) return { intent: 'no' };
    const command = findCommand(s);
    if (command) return { intent: 'command', command };
    return { intent: 'unclear' };
  }


  /* ---------- measuring commands: next window, cut it, call it kitchen ---------- */
  function parseMeasureCommand(text) {
    const s = normalize(text);
    const name = s.match(/^(?:ok |so )?(?:call it|name it|name|this is|its the|room is|room|rename it|rename to|rename)\s+(.+)$/);
    if (name && /[a-z]{2}/.test(name[1])) return { cmd: 'name', name: tidyName(name[1]) };
    if (/\b(next|new|another) (window|door|one|opening)\b/.test(s)) return { cmd: 'nextWindow' };
    if (/\b(cut it|start cutting|cutting|go cut|saw mode|lets cut|cut list)\b/.test(s)) return { cmd: 'cut' };
    return null;
  }
  function tidyName(raw) {
    const t = String(raw).replace(/\b(window|please)\b$/g, '').trim();
    return t.split(' ').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ').slice(0, 40) || 'Window';
  }

  /* ---------- staff bead cut list (top = top width, sides = heights, exact, mitred) ---------- */
  const PIECES = [
    { piece: 'left', label: 'Left staff bead', from: 'hL' },
    { piece: 'right', label: 'Right staff bead', from: 'hR' },
    { piece: 'top', label: 'Top staff bead', from: 'wTop' }
  ];
  function cutList(openings) {
    const out = [];
    openings.forEach((o, oi) => {
      if (o.context === 'leaf') return; // door leaves get no staff beads
      PIECES.forEach((p) => {
        const len = confirmedValue(o.values, p.from);
        out.push({ key: o.id + ':' + p.piece, openingId: o.id, openingIndex: oi, windowLabel: o.label, piece: p.piece, label: p.label, length: len, cut: !!(o.cuts && o.cuts[p.piece]) });
      });
    });
    return out;
  }

  /* ---------- saw mode phrases ---------- */
  const SAW_PIECE = [['top', /\b(top|head|header|tap|tops)\b/], ['left', /\b(left|lift|laft)\b/], ['right', /\b(right|write|rite)\b/], ['side', /\b(side|sides)\b/]];
  function parseSaw(text, windows) {
    const s = normalize(text);
    if (!s) return { cmd: 'none' };
    if (/\b(whats left|what is left|how many|remaining|how much left|whats remaining|how many left)\b/.test(s)) return { cmd: 'left' };
    if (/\b(which window|what window|where am i|which one is this|which door)\b/.test(s)) return { cmd: 'which' };
    if (/\b(measure|measuring|start measuring)\b/.test(s)) return { cmd: 'measure' };
    if (/\b(next|another) (window|door)\b/.test(s)) return { cmd: 'nextWindow' };
    // asking for a piece, maybe of a named window
    let piece = null;
    for (const [p, re] of SAW_PIECE) if (re.test(s)) { piece = p; break; }
    let win = null;
    const num = s.match(/\b(?:window|door|number|w)\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/);
    if (num) {
      const n = /^\d+$/.test(num[1]) ? Number(num[1]) : UNITS[num[1]] || TEENS[num[1]];
      const byLabel = (windows || []).find((w) => normalize(w.label).replace(/\s/g, '') === 'w' + n);
      win = byLabel ? byLabel.index : n - 1;
    } else if (windows) {
      let best = null, bestScore = 0;
      windows.forEach((w) => {
        const words = normalize(w.label).split(' ').filter((x) => x && !['window', 'door', 'the', 'room'].includes(x));
        if (!words.length) return;
        const hit = words.filter((x) => new RegExp('\\b' + x + '\\b').test(s)).length;
        const score = hit / words.length;
        if (hit && score > bestScore) { best = w.index; bestScore = score; }
      });
      if (best !== null && bestScore >= 0.5) win = best;
    }
    if (piece || win !== null) return { cmd: 'piece', piece, window: win };
    if (/\b(back|undo|previous|go back|mistake|wrong)\b/.test(s)) return { cmd: 'back' };
    if (/\b(skip|later|pass)\b/.test(s)) return { cmd: 'skip' };
    if (/\b(stop|pause|wait|quiet|enough|finish)\b/.test(s)) return { cmd: 'stop' };
    if (/\b(again|repeat|what|pardon|say again|sorry|come again|how long|length)\b/.test(s)) return { cmd: 'repeat' };
    if (/\b(cut|done|next|ok|okay|yes|yeah|yep|got it|finished|good|grand|taip|right)\b/.test(s)) return { cmd: 'cut' };
    return { cmd: 'none' };
  }
  function sawSpeech(item) {
    return `${item.windowLabel}, ${item.label.toLowerCase()}, ${sayNumber(item.length)}, mitre both ends.`;
  }


  /* ---------- natural talk ---------- */
  const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const TENS_W = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  function words99(n) { return n < 20 ? ONES[n] : TENS_W[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : ''); }
  function words(n) {
    if (n < 100) return words99(n);
    if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' and ' + words99(n % 100) : '');
    return words(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? (n % 1000 < 100 ? ' and ' : ' ') + words(n % 1000) : '');
  }
  /** Say a size the way a builder does: 2100 "twenty-one hundred", 2104 "twenty-one oh four", 1196 "eleven ninety-six". */
  function builderSay(v) {
    const r = Math.round(v * 10) / 10;
    if (!Number.isInteger(r)) return builderSay(Math.floor(r)) + ' point ' + ONES[Math.round((r - Math.floor(r)) * 10)];
    const n = r;
    if (n < 0 || n >= 100000) return String(n);
    if (n % 1000 === 0 && n > 0) return words(n);
    if ((n >= 1000 && n < 10000) || (n >= 100 && n < 1000 && n % 100 !== 0)) {
      const hi = Math.floor(n / 100), lo = n % 100;
      if (lo === 0) return words99(hi) + ' hundred';
      return words99(hi) + (lo < 10 ? ' oh ' + ONES[lo] : ' ' + words99(lo));
    }
    return words(n);
  }
  const SPOKEN = { hL: 'left side', hR: 'right side', wTop: 'top', wBot: 'bottom', wMid: 'middle', hC: 'centre', aW: 'width allowance', aH: 'height allowance' };
  const pickOne = (arr, rnd) => arr[Math.floor((rnd === undefined ? Math.random() : rnd) * arr.length) % arr.length];
  const capFirst = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  function naturalConfirm(field, v, note, rnd) {
    const n = builderSay(v), f = SPOKEN[field] || FIELD[field].label.toLowerCase();
    if (note) return capFirst(n) + ' again for the ' + f + '?';
    const warn = unusual(field, v) ? 'Hm, check this. ' : '';
    return warn + pickOne([capFirst(n) + ', ' + f + '. That right?', capFirst(f) + ', ' + n + '?', 'Got ' + n + ' for the ' + f + '. Right?', capFirst(n) + ' on the ' + f + '?'], rnd);
  }
  const naturalAck = (rnd) => pickOne(['Grand.', 'Lovely.', 'Sound.', 'Got it.', 'Perfect.'], rnd);
  function naturalPrompt(field, rnd) {
    const f = SPOKEN[field] || FIELD[field].label.toLowerCase();
    return pickOne([capFirst(f) + '?', 'Now the ' + f + '.', capFirst(f) + ' next.', 'And the ' + f + '?'], rnd);
  }
  const naturalNo = (field, rnd) => pickOne(['Grand, what is it?', 'OK, say it again.', 'No bother. What’s the ' + (SPOKEN[field] || 'size') + '?'], rnd);

  /** Simple speech the phone understands by itself: numbers, size names, yes/no, filler. Anything else goes to the AI. */
  const SIMPLE_EXTRA = new Set(['mm', 'mil', 'mils', 'millimetres', 'millimeters', 'its', 'it', 'is', 'the', 'a', 'and', 'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'ok', 'okay', 'correct', 'grand', 'taip', 'side', 'one']);
  function isSimple(text) {
    const tokens = normalize(text).split(' ').map((t) => t.replace(/^\.+|\.+$/g, '')).filter(Boolean);
    if (!tokens.length) return true;
    return tokens.every((t) => /^\d+(\.\d+)?$/.test(t) || t in UNITS || t in TEENS || t in TENS || HUNDRED.has(t) || THOUSAND.has(t) || POINT.has(t) || t in POS || t in DIM || ALLOW.has(t) || SIMPLE_EXTRA.has(t) || t === 'oh');
  }
  /** AI field names <-> app fields */
  const AI_FIELD = { left: 'hL', right: 'hR', top: 'wTop', bottom: 'wBot' };
  const TO_AI = { hL: 'left', hR: 'right', wTop: 'top', wBot: 'bottom' };

  /* ---------- formatting & read-back ---------- */
  function fmt(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    const r = Math.round(v * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  }
  function sayNumber(v) {
    const s = fmt(v);
    return s.includes('.') ? s.replace('.', ' point ') : s;
  }
  function unusual(field, v) {
    const g = FIELD[field].group;
    if (g === 'a') return v > 150;
    return v < 150 || v > 6000;
  }
  function readback(field, v, note) {
    const warn = unusual(field, v) ? 'Check this. ' : '';
    return `${warn}${FIELD[field].label}, ${sayNumber(v)} millimetres${note ? ', ' + note : ''}. Correct?`;
  }

  /* ---------- measurement record helpers ---------- */
  function confirmedValue(values, key) {
    const e = values && values[key];
    return e && e.confirmed === true && typeof e.value === 'number' && isFinite(e.value) ? e.value : null;
  }

  function workshop(values, mode) {
    function side(keys, akey) {
      const vals = keys.map((k) => ({ key: k, v: confirmedValue(values, k) }));
      const missing = vals.filter((x) => x.v === null).map((x) => x.key);
      const allowance = confirmedValue(values, akey); // never defaults to zero
      if (allowance === null) missing.push(akey);
      const have = vals.filter((x) => x.v !== null);
      let min = null, minKey = null, spread = null;
      if (have.length) {
        const m = have.reduce((a, b) => (b.v < a.v ? b : a));
        min = m.v; minKey = m.key;
        spread = Math.max(...have.map((x) => x.v)) - min;
      }
      const ok = missing.length === 0;
      return { ok, value: ok ? Math.round((min - allowance) * 10) / 10 : null, min, minKey, allowance, missing, spread };
    }
    if (mode === 'quick') return { width: side(['wTop', 'wBot'], 'aW'), height: side(['hL', 'hR'], 'aH') };
    return { width: side(WIDTHS, 'aW'), height: side(HEIGHTS, 'aH') };
  }

  function nextUnconfirmed(values, fromKey, mode) {
    const keys = keysFor(mode);
    const from = keys.indexOf(fromKey); // -1 = start at the first field
    for (let step = 1; step <= keys.length; step++) {
      const k = keys[(from + step + keys.length) % keys.length];
      if (confirmedValue(values, k) === null) return k;
    }
    return null;
  }

  /** returns a NEW values object with the field confirmed; previous value kept in history by caller */
  function confirmValue(values, field, value, meta) {
    if (!FIELD[field]) throw new Error('Unknown field ' + field);
    if (typeof value !== 'number' || !isFinite(value) || value < 0) throw new Error('Bad value');
    const out = Object.assign({}, values);
    out[field] = Object.assign({ value, confirmed: true, at: Date.now() }, meta || {});
    return out;
  }

  /* ---------- backups ---------- */
  function validateBackup(obj) {
    const errors = [];
    if (!obj || typeof obj !== 'object') return { ok: false, errors: ['Not a backup file'] };
    const surveys = Array.isArray(obj.surveys) ? obj.surveys : (obj.survey ? [obj.survey] : null);
    if (!surveys) return { ok: false, errors: ['No surveys in file'] };
    const clean = [];
    surveys.forEach((s, si) => {
      if (!s || typeof s !== 'object' || !Array.isArray(s.openings)) { errors.push(`Survey ${si + 1} is damaged`); return; }
      const openings = s.openings.map((o) => {
        const values = {};
        Object.keys(o.values || {}).forEach((k) => {
          const e = o.values[k];
          if (FIELD[k] && e && typeof e.value === 'number' && isFinite(e.value) && e.value >= 0) values[k] = { value: e.value, confirmed: e.confirmed === true, at: e.at || null, via: e.via || null };
        });
        return { id: String(o.id || ''), mode: MODES[o.mode] ? o.mode : (values.wMid || values.hC ? 'full' : 'quick'), label: String(o.label || 'Opening').slice(0, 60), kind: o.kind === 'door' ? 'door' : 'window', context: CONTEXTS[o.context] ? o.context : 'opening', notes: String(o.notes || '').slice(0, 500), values };
      });
      clean.push({ id: String(s.id || ''), name: String(s.name || 'Survey').slice(0, 80), address: String(s.address || '').slice(0, 160), createdAt: s.createdAt || Date.now(), updatedAt: s.updatedAt || Date.now(), openings, history: Array.isArray(s.history) ? s.history.slice(-2000) : [] });
    });
    return { ok: clean.length > 0, surveys: clean, errors };
  }

  const api = { FIELDS, FIELD, MODES, keysFor, builderSay, naturalConfirm, naturalAck, naturalPrompt, naturalNo, isSimple, AI_FIELD, TO_AI, SPOKEN, parseMeasureCommand, cutList, parseSaw, sawSpeech, PIECES, WIDTHS, HEIGHTS, CONTEXTS, normalize, parseNumbers, parseUtterance, parseConfirm, readback, fmt, sayNumber, unusual, workshop, nextUnconfirmed, confirmValue, confirmedValue, validateBackup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MeasureLogic = api;
})(typeof self !== 'undefined' ? self : this);
