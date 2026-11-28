/* 书架合并：同一本书（书名、作者对得上）不管从哪来——网盘 TXT、自己导入、搜书下载、番茄/晋江导书——
   书架上只留一本，每章只留一个版本。内容不一样的重复章节弹出来让你挑。
   用到 index.html 里的全局：$, el, db, txRW, reqP, bookList, bookText, bookAdd, bookChapGet, bookChapPut, CHAPTER */
(() => {
  "use strict";

  const clean = s => String(s || "").replace(/[​-‏﻿]/g, "").replace(/ /g, " ").replace(/\s+/g, " ").trim();
  const norm = t => clean(t).replace(/（\s*\d+\s*章\s*）$/, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  const sameText = (a, b) => String(a).replace(/\s+/g, "") === String(b).replace(/\s+/g, "");
  const PLACEHOLDER = /^（这一章(没有下载成功|没有正文|没有导出|没买)[^）]*）$/;
  const realText = t => { t = String(t || "").trim(); return PLACEHOLDER.test(t) ? "" : t; };

  const CN = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  function chapNo(name) {
    const m = String(name).match(/第\s*([0-9０-９]+|[零〇一二两三四五六七八九十百千]+)\s*[章节回话]/);
    if (!m) return NaN;
    const d = m[1].replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 65248));
    if (/^[0-9]+$/.test(d)) return parseInt(d, 10);
    let total = 0, cur = 0;
    for (const ch of d) {
      if (ch in CN) cur = CN[ch];
      else if (ch === "十") { total += (cur || 1) * 10; cur = 0; }
      else if (ch === "百") { total += (cur || 1) * 100; cur = 0; }
      else if (ch === "千") { total += (cur || 1) * 1000; cur = 0; }
    }
    return total + cur;
  }
  // 不同来源章节名写法不一样（「第6章 无光之海06」「无光之海06」「第六章」），拆成：章号 no + 去掉「第N章」后的名字 t
  function chapId(name) {
    const s = clean(name);
    const t = s.replace(/^第\s*[0-9０-９零〇一二两三四五六七八九十百千万]+\s*[章节回话卷]\s*/, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
    const no = chapNo(s);
    return { no: isNaN(no) ? null : no, t };
  }
  const mkEntry = (name, text, src, so, err) => { const id = chapId(name); return { no: id.no, t: id.t, name: clean(name), src, so: so == null ? null : so, text: realText(text), err: err || "" }; };

  // 把一整本 txt 按章节标题切开。返回 {head, chapters:[{name,text}]}
  function splitTxt(text) {
    const src = String(text || "").replace(/\r\n?/g, "\n");
    const re = new RegExp(CHAPTER.source, "gmi");
    const marks = []; let m;
    while ((m = re.exec(src))) {
      marks.push({ at: m.index, end: m.index + m[0].length, name: m[0].trim() });
      if (m[0].length === 0) re.lastIndex++;
    }
    let chapters = [];
    for (let i = 0; i < marks.length; i++) {
      const body = src.slice(marks[i].end, i + 1 < marks.length ? marks[i + 1].at : src.length).replace(/^\n+|\s+$/g, "");
      chapters.push({ name: marks[i].name, text: body });
    }
    // 开头的目录页：一串只有标题没有正文、后面又原样出现一遍的行，不算章节
    const later = new Map(); chapters.forEach((c, i) => later.set(clean(c.name), i));
    chapters = chapters.filter((c, i) => !(c.text.replace(/\s/g, "").length < 2 && later.get(clean(c.name)) > i));
    const head = marks.length ? src.slice(0, marks[0].at).trim() : "";
    return { head, chapters };
  }
  // 整本开头我们自己拼的「书名 / 作者：… 来源：…」两行不算简介
  const stripOwnHead = (h, title) => String(h || "").split("\n").filter((l, i) => !(i === 0 && norm(l) === norm(title)) && !/^作者：.*来源：/.test(l.trim())).join("\n").trim();

  const authorOk = (a, b) => { a = norm(a).replace(/^未知$/, ""); b = norm(b).replace(/^未知$/, ""); return !a || !b || a === b; };

  /* 读出一本书的章节表 {head, list:[entry]}；读不出（切不成章）返回 null。老格式都认：
     mg3：{v:3,head,list}；mg2 / 搜书上一版：{key:{ord,name,src,text}}；导书旧版：{章节名:{num,block}}；其它：按标题现切整本 */
  async function loadDoc(b) {
    let raw = null;
    try { raw = await bookChapGet(b.id); } catch (e) { }
    const fallbackSrc = b.platform && b.platform !== "多来源" ? b.platform : "原来的";
    if (raw && raw.v === 3 && Array.isArray(raw.list)) return { head: raw.head || "", list: raw.list };
    if (raw && typeof raw === "object") {
      const keys = Object.keys(raw).filter(k => k !== "__head");
      const vals = keys.map(k => raw[k]).filter(v => v && typeof v === "object");
      if (vals.length && vals.every(v => "block" in v)) {            // 导书旧版
        const arr = keys.map(k => ({ k, v: raw[k] })).sort((x, y) => (x.v.num || 0) - (y.v.num || 0));
        return { head: "", list: arr.map(x => {
          const block = String(x.v.block || ""), cut = block.indexOf("\n");
          const body = cut >= 0 && block.slice(0, cut).trim() === String(x.k).trim() ? block.slice(cut + 1) : block;
          return mkEntry(x.k, body, fallbackSrc, x.v.num < 1000000 ? x.v.num : null);
        }) };
      }
      if (vals.length && vals.every(v => "name" in v && "text" in v)) {   // mg2 / 搜书上一版
        const arr = vals.slice().sort((x, y) => (x.ord || 0) - (y.ord || 0));
        return { head: (raw.__head && raw.__head.text) || "", list: arr.map(v => mkEntry(v.name, v.text, v.src || fallbackSrc, null, v.err)) };
      }
    }
    const sp = splitTxt(await bookText(b.id));
    if (sp.chapters.length < 3) return null;
    return { head: stripOwnHead(sp.head, b.mtitle || b.name), list: sp.chapters.map((c, i) => mkEntry(c.name, c.text, fallbackSrc, i + 1)) };
  }

  function compose(title, author, doc, url) {
    const srcs = [...new Set(doc.list.filter(c => c.text).map(c => c.src))];
    // 书名和「作者/来源」那行挨着放成一块，阅读器目录里就不会多出一条「作者：…」
    const parts = [title + "\n" + "作者：" + (author || "未知") + "　来源：" + srcs.join("、") + (url ? "　" + url : "")];
    if (doc.head) parts.push(doc.head);
    for (const c of doc.list) parts.push(c.name + "\n\n" + (c.text || "（这一章没有正文" + (c.err ? "：" + c.err : "") + "）"));
    return { text: parts.join("\n\n\n") + "\n", srcs, total: doc.list.filter(c => c.text).length };
  }

  // 只换正文、其它信息（收藏、分类、来源…）原样保住
  async function saveBook(id, name, text, patch, doc) {
    await txRW(t => {
      const ms = t.objectStore("meta"), g = ms.get(id);
      g.onsuccess = () => { ms.put(Object.assign({}, g.result || {}, patch || {}, { id, name, chars: text.length, mtime: Date.now() })); };
      t.objectStore("text").put(text, id);
      t.objectStore("text").put(JSON.stringify({ v: 3, head: doc.head || "", list: doc.list }), id + "::chap");   // 正文和章节表同一笔写入
    });
  }

  // 在已有章节里找和这一章对得上的那条（used：这次合并里已经对上过的，不能再给第二章用）
  function findMatch(list, used, id, c, src) {
    let cands = list.filter(e => !used.has(e) && (
      id.t ? (e.t === id.t && (e.no == null || id.no == null || e.no === id.no))
        : id.no != null ? e.no === id.no
          : e.name === clean(c.name)));
    if (!cands.length && id.t && id.no != null) cands = list.filter(e => !used.has(e) && !e.t && e.no === id.no);   // 那边只有章号
    if (!cands.length) return null;
    if (cands.length === 1) return cands[0];
    return cands.find(e => e.src === src && e.so != null && e.so === c.ord) || cands[0];   // 好几个同名的：同来源按目录序号认，否则按先后
  }

  let chain = Promise.resolve();
  // 一次只做一本的合并：前一本还在等你挑章节时，后来的排队，免得互相覆盖
  const shelfMerge = o => { const p = chain.then(() => run(o), () => run(o)); chain = p.catch(() => { }); return p; };

  /* o = { title, author, src（来源名）, chapters:[{name, text, ord, err}], head（简介，可无）, url, extra（要写进书的其它信息）,
           onlyIfExists（书架上没有对得上的书就什么都不做，返回 null） }
     返回 { id, name, existed, added, replaced, conflicts（冲突章数）, usedNew, total } */
  async function run(o) {
    const title = clean(o.title), tkey = norm(title);
    let books = [];
    try { books = await bookList(); } catch (e) { }
    // 找书架上对得上的那本：书名一样，作者一样（或有一边不知道作者）。优先已经按章存好的
    const generic = !tkey || /^(未命名|分享的文本)$/.test(title);
    const cands = generic ? [] : books.filter(b => b.kind !== "catalog" && norm(b.mtitle || b.name) === tkey && authorOk(b.author, o.author))
      .sort((a, b) => (b.mg ? 1 : 0) - (a.mg ? 1 : 0));
    let ex = null, doc = null;
    for (const b of cands) { const d = await loadDoc(b); if (d) { ex = b; doc = d; break; } }   // 切不出章节的那本没法逐章比，跳过
    if (!ex) { if (o.onlyIfExists) return null; doc = { head: "", list: [] }; }

    const list = doc.list, used = new Set();
    let added = 0, replaced = 0, anchor = null; let lead = []; const conflicts = [];
    const numOf = e => e.no != null ? e.no : e.so;
    o.chapters.forEach((c, i) => {
      const id = chapId(c.name), has = !!realText(c.text);
      const ord = typeof c.ord === "number" ? c.ord : i + 1;
      const hit = findMatch(list, used, id, { name: c.name, ord }, o.src);
      if (!hit) {
        const e = mkEntry(c.name, c.text, o.src, ord, has ? "" : (c.err || ""));
        used.add(e); if (has) added++;
        if (anchor) { list.splice(list.indexOf(anchor) + 1, 0, e); anchor = e; }   // 紧跟在它前一章后面
        else lead.push(e);                                                          // 前面还没有对得上的章，先攒着
        return;
      }
      used.add(hit);
      if (lead.length) { list.splice(list.indexOf(hit), 0, ...lead); lead = []; }   // 攒着的那几章放在第一个对得上的章前面
      anchor = hit;
      if (hit.no == null && id.no != null) { hit.name = clean(c.name); hit.no = id.no; if (!hit.t) hit.t = id.t; }   // 章节名取带「第N章」的
      if (!has) return;                                                             // 这次没拿到正文，原来的不动
      if (!hit.text || hit.src === o.src || sameText(hit.text, c.text)) {           // 原来是空的 / 同一来源重下 / 内容一样
        if (!hit.text) added++; else if (!sameText(hit.text, c.text)) replaced++;
        hit.text = realText(c.text); hit.src = o.src; hit.so = ord; hit.err = ""; return;
      }
      conflicts.push({ e: hit, name: hit.name, old: { src: hit.src, text: hit.text }, neu: { src: o.src, text: realText(c.text), so: ord } });
    });
    if (lead.length) {          // 这次的章节一章都没对上：按章号插到该在的位置
      const n0 = numOf(lead[0]);
      let at = n0 == null ? -1 : list.findIndex(e => numOf(e) != null && numOf(e) > n0);
      if (at < 0) at = list.length;
      list.splice(at, 0, ...lead);
    }
    if (o.head && !doc.head) doc.head = String(o.head).trim();

    let usedNew = 0;
    if (conflicts.length) {
      const choice = await pickConflicts(title, conflicts);
      conflicts.forEach((cf, i) => { if (choice[i] === "new") { cf.e.text = cf.neu.text; cf.e.src = cf.neu.src; cf.e.so = cf.neu.so; usedNew++; } });
    }

    const author = (ex && ex.author) || clean(o.author) || "";
    const url = (o.extra && o.extra.url) || (ex && ex.url) || o.url || "";
    const out = compose(title, author, doc, url);
    const id = ex ? ex.id : "mg-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const name = ex ? ((ex.name || title).replace(/（\s*\d+\s*章\s*）$/, "")) : title;   // 你改过名就沿用
    await saveBook(id, name, out.text, Object.assign({}, o.extra || {}, {
      mg: 3, mtitle: title, author, url, platform: out.srcs.length > 1 ? "多来源" : (out.srcs[0] || o.src)
    }), doc);
    return { id, name, existed: !!ex, added, replaced, conflicts: conflicts.length, usedNew, total: out.total };
  }

  /* 冲突挑选：全屏弹出，一次看一章，左右切换；每章两边来源各一块可滚动的预览。返回 ["old"|"new", …]（和 conflicts 一一对应） */
  function pickConflicts(title, conflicts) {
    return new Promise(resolve => {
      const choice = conflicts.map(() => "new");
      let idx = 0;
      const ov = el("div"); ov.id = "mgPick"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-label", "挑选重复章节");
      const top = el("div", "mgbar");
      const pos = el("div", "mgpos"), nm = el("div", "mgname");
      top.append(el("div", "mgtitle", "《" + title + "》有重复的章节，每章留一个"), pos, nm);

      const body = el("div", "mgbody");
      const mkPane = which => {
        const p = el("div", "mgpane"), lb = el("label"), rd = el("input"), tx = el("span"), pv = el("div", "pv");
        rd.type = "radio"; rd.name = "mgpick"; pv.tabIndex = 0;
        lb.append(rd, tx); p.append(lb, pv);
        rd.onchange = () => { if (rd.checked) { choice[idx] = which; paint(); } };
        return { p, rd, tx, pv };
      };
      const pn = mkPane("new"), po = mkPane("old");
      body.append(pn.p, po.p);

      const foot = el("div", "mgfoot");
      const nav = el("div", "row fill"), prev = el("button", null, "‹ 上一章"), next = el("button", null, "下一章 ›");
      nav.append(prev, next);
      const bulkRow = el("div", "row fill"), bulk = el("select");
      bulk.setAttribute("aria-label", "批量选择来源");
      const o0 = el("option", null, "批量：重复的章节全部用…"); o0.value = ""; bulk.append(o0);
      const srcs = [...new Set(conflicts.flatMap(c => [c.neu.src, c.old.src]))];
      for (const s of srcs) {
        const n = conflicts.filter(c => c.neu.src === s || c.old.src === s).length;
        const op = el("option", null, "全部用「" + s + "」的（" + n + " 章）"); op.value = s; bulk.append(op);
      }
      bulkRow.append(bulk);
      const ok = el("button", "primary", "");
      foot.append(nav, bulkRow, ok);
      ov.append(top, body, foot);

      const paint = () => {
        const cf = conflicts[idx], ch = choice[idx];
        pos.textContent = "第 " + (idx + 1) + " / " + conflicts.length + " 章";
        nm.textContent = cf.name;
        pn.tx.textContent = "这次新来的 · " + cf.neu.src + " · " + cf.neu.text.length + " 字";
        po.tx.textContent = "书架上原来的 · " + cf.old.src + " · " + cf.old.text.length + " 字";
        pn.rd.checked = ch === "new"; po.rd.checked = ch === "old";
        pn.p.classList.toggle("on", ch === "new"); po.p.classList.toggle("on", ch === "old");
        prev.disabled = idx === 0; next.disabled = idx === conflicts.length - 1;
        const nNew = choice.filter(c => c === "new").length;
        ok.textContent = "选好了，存进书架（" + nNew + " 章用新的，" + (conflicts.length - nNew) + " 章留原来的）";
      };
      const go = i => {
        idx = Math.max(0, Math.min(conflicts.length - 1, i));
        const cf = conflicts[idx];
        pn.pv.textContent = cf.neu.text; po.pv.textContent = cf.old.text;
        pn.pv.scrollTop = 0; po.pv.scrollTop = 0;
        paint();
      };
      prev.onclick = () => go(idx - 1);
      next.onclick = () => go(idx + 1);
      bulk.onchange = () => {
        const s = bulk.value; if (!s) return;
        conflicts.forEach((c, i) => { if (c.neu.src === s) choice[i] = "new"; else if (c.old.src === s) choice[i] = "old"; });
        bulk.value = ""; paint();
      };
      // 在顶栏、底栏上左右滑也能切换章节（预览区留给上下滚动）
      let sx = 0, sy = 0;
      const ts = e => { const t = e.changedTouches[0]; sx = t.clientX; sy = t.clientY; };
      const te = e => { const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 2) go(idx + (dx < 0 ? 1 : -1)); };
      for (const z of [top, nav]) { z.addEventListener("touchstart", ts, { passive: true }); z.addEventListener("touchend", te, { passive: true }); }
      // 手机返回键：不让它把 App 退掉（下好的章节还没存），留在这一屏
      let open = true;
      const onPop = () => { if (open) { try { history.pushState({ mg: 1 }, ""); } catch (e) { } } };
      try { history.pushState({ mg: 1 }, ""); } catch (e) { }
      window.addEventListener("popstate", onPop, true);
      ok.onclick = () => { open = false; window.removeEventListener("popstate", onPop, true); ov.remove(); resolve(choice); };
      document.body.append(ov);
      go(0);
    });
  }

  // 整本 txt（导入、分享、网盘转存）：书架上有对得上的书就逐章并进去；没有就返回 null，由调用方照原样存一本
  async function shelfMergeTxt(title, author, text, src, extra) {
    const sp = splitTxt(text);
    if (sp.chapters.length < 3) return null;        // 切不出章节，没法逐章比
    return shelfMerge({ title, author, src, head: stripOwnHead(sp.head, title), extra, onlyIfExists: true,
      chapters: sp.chapters.map((c, i) => ({ name: c.name, text: c.text, ord: i + 1 })) });
  }

  /* 从书里删掉几章。picks：[{title, occ, from, to}]——title 是章节名，occ 是同名里的第几个（从 0 起），
     from/to 是这章在整本文字里的行号范围（阅读器给的，没按章存的书用它直接切）。返回新的整本文字 */
  async function shelfDeleteChapters(bookId, picks) {
    const d = await db();
    const meta = await reqP(d.transaction("meta").objectStore("meta").get(bookId));
    if (!meta) throw new Error("书不见了");
    let raw = null; try { raw = await bookChapGet(bookId); } catch (e) { }
    if (meta.mg === 3 && raw && raw.v === 3) {
      const doc = { head: raw.head || "", list: raw.list };
      const kill = new Set();
      for (const p of picks) {
        if (p.title === "开头" && p.from === 0) { doc.head = ""; continue; }
        const same = doc.list.filter(e => e.name === clean(p.title));
        if (same[p.occ]) kill.add(same[p.occ]);
      }
      doc.list = doc.list.filter(e => !kill.has(e));
      const out = compose(meta.mtitle || meta.name, meta.author, doc, meta.url);
      await saveBook(bookId, meta.name, out.text, { platform: out.srcs.length > 1 ? "多来源" : (out.srcs[0] || meta.platform) }, doc);
      return out.text;
    }
    // 没按章存的书：按行号把这几章从整本里切掉
    const lines = String(await bookText(bookId) || "").replace(/\r\n?/g, "\n").split("\n");
    const drop = new Array(lines.length).fill(false);
    for (const p of picks) for (let i = p.from; i < p.to && i < lines.length; i++) drop[i] = true;
    const text = lines.filter((l, i) => !drop[i]).join("\n").replace(/\n{4,}/g, "\n\n\n");
    await txRW(t => {
      const ms = t.objectStore("meta"), g = ms.get(bookId);
      g.onsuccess = () => { if (g.result) ms.put(Object.assign({}, g.result, { chars: text.length })); };
      t.objectStore("text").put(text, bookId);
      t.objectStore("text").delete(bookId + "::chap");      // 旧的章节表和正文对不上了，丢掉，下次合并时现切
    });
    return text;
  }

  window.shelfMerge = shelfMerge;
  window.shelfMergeTxt = shelfMergeTxt;
  window.shelfSplitTxt = splitTxt;
  window.shelfDeleteChapters = shelfDeleteChapters;
})();
