/* web-search.js: 在线站点搜书 → 预览 → 选章节 → 下载
   加载时机：在 index.html 主脚本和 reader.js 之后，共享全局的
   $, el, NATIVE, decode, http, bookAdd, bookText, loadBooks, show, fmtChars, fileOut, safe, openReader */
(() => {
  "use strict";

  const UA = navigator.userAgent;
  // 用桌面 UA 请求搜索引擎，拿稳定的桌面版结果页布局
  const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
  // 搜索引擎（"找书"入口）：默认 Bing，反爬宽松、结果好解析。可在 localStorage sf:engine 覆盖
  // 搜索引擎预设（"找书"入口）。render:true 用隐藏 WebView 渲染（JS 重的引擎必须）
  const ENGINES = {
    quark: { name: "夸克", base: "https://quark.sm.cn/s?q=", host: "sm.cn", render: false, warmup: "https://quark.sm.cn/", pages: 3, pageParam: "&page=" },
    bing: { name: "Bing", base: "https://cn.bing.com/search?q=", host: "bing.com", render: false, quote: true },
    so360: { name: "360", base: "https://www.so.com/s?q=", host: "so.com", render: false },
    sogou: { name: "搜狗", base: "https://www.sogou.com/web?query=", host: "sogou.com", render: true },
  };
  let engineId = "quark";
  try { const id = localStorage.getItem("sf:engineId"); if (id && ENGINES[id]) engineId = id; } catch (e) { }
  function ENG() { return ENGINES[engineId] || ENGINES.quark; }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ============================================================
     工具函数
     ============================================================ */

  // 超时包装：原生请求有时会卡住不返回，到点就当连不上处理，避免整页干等
  function withTimeout(promise, ms) {
    let t;
    const timer = new Promise((_, rej) => { t = setTimeout(() => rej(new Error("连不上：超时")), ms); });
    return Promise.race([promise, timer]).finally(() => clearTimeout(t));
  }

  async function fetchPage(url, timeout = 14000, ua = UA, direct = true) {
    let html, finalUrl = url;
    if (NATIVE) {
      let r;
      try {
        r = await withTimeout(Capacitor.nativePromise("AppTools", "get", { url, redirect: true, ua, direct }), timeout);
      } catch (e) {
        throw new Error("连不上：" + ((e && e.message) || e));
      }
      if ([403, 429, 503].includes(r.status))
        throw new Error("网站拦了请求（HTTP " + r.status + "），可能需要人机验证或稍后再试");
      if (r.status === 301 || r.status === 302) {
        const loc = r.location || "";
        if (loc) return fetchPage(loc.startsWith("http") ? loc : new URL(loc, url).href, timeout, ua, direct);
        throw new Error("网站跳转了但没给新地址（HTTP " + r.status + "）");
      }
      if (r.status !== 200) throw new Error("HTTP " + r.status);
      const bytes = r.data
        ? Uint8Array.from(atob(r.data), c => c.charCodeAt(0))
        : new Uint8Array(0);
      html = decode(bytes);
      if (r.url) finalUrl = r.url;           // 跟过跳转后的真实网址
    } else {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), timeout);
      let res;
      try { res = await fetch(url, { signal: ctrl.signal }); }
      catch (e) { throw new Error("连不上：" + ((e && e.message) || e)); }
      finally { clearTimeout(to); }
      if (!res.ok) throw new Error("HTTP " + res.status);
      html = await res.text();
    }
    return { html, doc: new DOMParser().parseFromString(html, "text/html"), url: finalUrl };
  }

  // 用隐藏 WebView 渲染页面（执行 JS、带 cookie），能过大多数反爬。只在 App 里可用。
  // 用隐藏的真浏览器（WebView）打开页面再取整页：跟你自己用浏览器打开是同一套会话和 cookie。
  // until：一段 JS 表达式，页面里为真才算加载好；不给就等正文有点内容为止。
  const READY_TEXT = "document.body&&document.body.innerText.length>200";
  async function fetchRendered(url, ua, timeout, until) {
    if (!NATIVE) throw new Error("渲染模式只能在 App 里用");
    let r;
    try {
      r = await Capacitor.nativePromise("AppTools", "getRendered",
        { url, ua: ua || UA, timeout: timeout || 15000, generic: true, until: until || READY_TEXT, settle: 700 });
    } catch (e) {
      throw new Error("连不上：" + ((e && e.message) || e));
    }
    if (!r || !r.data) throw new Error("页面没返回内容");
    const html = decode(Uint8Array.from(atob(r.data), c => c.charCodeAt(0)));
    // 浏览器自己的「网页无法打开」页不是站点内容，别当成正常页面往下解析
    if (/net::ERR_|id="main-frame-error"|ERR_CONNECTION|ERR_TIMED_OUT|ERR_NAME_NOT_RESOLVED/.test(html))
      throw new Error("连不上：这个站从你现在的网络打不开");
    return { html, doc: new DOMParser().parseFromString(html, "text/html") };
  }

  async function fetchSmart(url, timeout, ua) {
    try {
      return await fetchPage(url, timeout || 16000, ua || UA);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (NATIVE && /HTTP 403|拦了请求|超时|连不上|HTTP 5/.test(msg)) {
        return await fetchRendered(url, ua || UA, (timeout || 9000) + 9000);
      }
      throw e;
    }
  }

  // 相关度：结果标题是否跟搜索词沾边（过滤掉把书名拆成单字搜出来的字典等噪音）
  function relevant(title, kw) {
    title = String(title || "");
    const k = String(kw || "").replace(/\s+/g, "");
    if (!k) return true;
    if (title.indexOf(k) >= 0) return true;
    if (k.length <= 3) return title.indexOf(k) >= 0;
    const n = Math.min(4, k.length);               // 任一长度4的连续子串命中即算相关
    for (let i = 0; i + n <= k.length; i++)
      if (title.indexOf(k.slice(i, i + n)) >= 0) return true;
    return false;
  }

  function cleanStr(s) {
    return String(s || "")
      .replace(/[​‌‍⁠﻿]/g, "")
      .replace(/ /g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function textOf(node) {
    if (!node) return "";
    const c = node.cloneNode(true);
    c.querySelectorAll("script, style, noscript, iframe").forEach(n => n.remove());
    c.querySelectorAll("br").forEach(n => n.replaceWith("\n"));
    c.querySelectorAll("p, div, li, h1, h2, h3, h4").forEach(n => n.append("\n"));
    return String(c.textContent || "")
      .split("\n").map(s => s.trim()).join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\n+|\n+$/g, "")
      .replace(/[​‌‍⁠﻿]/g, "")
      .replace(/ /g, " ");
  }

  // 通用正文提取（readability 式）：找页面上文字最密集、链接最少的那块。
  // 不依赖任何站名选择器，覆盖绝大多数小说站。已用真实页面验证。
  function readabilityBlock(doc) {
    let best = null, bestScore = 0;
    for (const n of doc.querySelectorAll("div, article, section, td")) {
      const txt = (n.textContent || "").replace(/\s+/g, "");
      if (txt.length < 200) continue;
      let linkLen = 0;
      for (const a of n.querySelectorAll("a")) linkLen += (a.textContent || "").replace(/\s+/g, "").length;
      const density = txt.length ? linkLen / txt.length : 1;
      if (density > 0.25) continue;               // 链接太多 = 导航/目录，不是正文
      const breaks = n.querySelectorAll("br, p").length;
      const score = txt.length * (1 - density) + breaks * 30;
      if (score > bestScore) { bestScore = score; best = n; }
    }
    // 向下收紧：某个子块占了绝大部分文字就用子块（避免带上外层的按钮栏）
    if (best) for (let i = 0; i < 3; i++) {
      const total = (best.textContent || "").replace(/\s+/g, "").length;
      let big = null;
      for (const c of best.children) if ((c.textContent || "").replace(/\s+/g, "").length > total * 0.8) { big = c; break; }
      if (big && big !== best) best = big; else break;
    }
    return best;
  }

  /* ============================================================
     解析规则：笔趣阁通用 —— 覆盖绝大多数镜像站
     ============================================================ */

  /*CATALOG-BEGIN*/
  // ───── 通用目录提取：不认站点的 CSS 结构，只认「这本书的章节链接长什么样」 ─────
  const urlNoHash = u => String(u || "").replace(/#.*$/, "");
  const urlShape = u => { try { const x = new URL(u); return x.pathname.replace(/\d+/g, "N") + (x.search ? "?" : ""); } catch (e) { return ""; } };
  const bookIdOf = u => { try { return (new URL(u).pathname.match(/\/(\d{3,})(?:[\/_.]|$)/) || [])[1] || ""; } catch (e) { return ""; } };
  const NAV_TEXT = /^(上一页|下一页|上页|下页|首页|尾页|末页|目录|章节目录|全部章节|更多章节|查看目录|完整目录|查看全部章节|加入书架|我的书架|书架|开始阅读|立即阅读|点击阅读|从头阅读|继续阅读|免费阅读|阅读|在线阅读|txt下载|下载|返回|投推荐票|上一章|下一章|.*>>|<<.*)$/i;

  // 一页里属于这本书的章节链接（按出现顺序，可能有重复——「最新章节」那一小块常常和正式目录重复）
  function chapterLinksOf(doc, pageUrl) {
    const id = bookIdOf(pageUrl);
    if (!id) return [];
    const here = urlNoHash(pageUrl).replace(/\?.*$/, "");
    const cand = [];
    for (const a of doc.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href");
      if (!href || href === "#" || /^javascript:/i.test(href)) continue;
      let abs; try { abs = urlNoHash(new URL(href, pageUrl).href); } catch (e) { continue; }
      if (abs.indexOf(id) < 0) continue;
      if (abs.replace(/\?.*$/, "") === here) continue;                 // 指回本页（含翻页参数）的不是章节
      const name = cleanStr(a.textContent);
      if (!name || name.length > 80 || NAV_TEXT.test(name)) continue;
      cand.push({ url: abs, name, shape: urlShape(abs) });
    }
    if (!cand.length) return [];
    // 章节链接的网址「形状」都一样（/xs/N/N.html），数量最多的那种形状就是章节
    const cnt = new Map();
    for (const c of cand) cnt.set(c.shape, (cnt.get(c.shape) || 0) + 1);
    let best = "", bestN = 0;
    for (const [k, n] of cnt) if (n > bestN) { best = k; bestN = n; }
    return cand.filter(c => c.shape === best);
  }

  // 目录的其它分页（下拉框里的「第101-200条」那种）
  function catalogPagesOf(doc, pageUrl, chapterShape) {
    // 返回下拉框里的全部分页（含当前页），按下拉框的顺序——这就是目录的真实页序
    const id = bookIdOf(pageUrl), out = [], seen = new Set();
    for (const o of doc.querySelectorAll("select option[value]")) {
      const v = o.getAttribute("value");
      if (!v || /^javascript:/i.test(v)) continue;
      let abs; try { abs = urlNoHash(new URL(v, pageUrl).href); } catch (e) { continue; }
      if (/^\d+$/.test(v.trim())) continue;                            // 纯页码，不是地址
      if (id && abs.indexOf(id) < 0) continue;
      if (chapterShape && urlShape(abs) === chapterShape) continue;      // 「跳到某章」的下拉框，不是目录分页
      if (seen.has(abs)) continue;
      seen.add(abs); out.push(abs);
      if (out.length >= 150) break;
    }
    return out;
  }
  function nextCatalogPage(doc, pageUrl) {
    const id = bookIdOf(pageUrl);
    for (const a of doc.querySelectorAll("a[href]")) {
      if (!/^(下一页|下页|下一页\s*[>»›]+)$/.test(cleanStr(a.textContent))) continue;
      const href = a.getAttribute("href");
      if (!href || href === "#" || /^javascript:/i.test(href)) continue;
      let abs; try { abs = urlNoHash(new URL(href, pageUrl).href); } catch (e) { continue; }
      if (id && abs.indexOf(id) < 0) continue;
      if (abs === urlNoHash(pageUrl)) continue;
      return abs;
    }
    return null;
  }
  // 「章节目录 / 全部章节 / 更多章节」这类通往完整目录的链接
  function fullCatalogLink(doc, pageUrl) {
    const id = bookIdOf(pageUrl);
    for (const a of doc.querySelectorAll("a[href]")) {
      const t = cleanStr(a.textContent);
      if (!/^(章节目录|全部章节|更多章节|查看目录|完整目录|查看全部章节|查看更多章节|全部目录|目录)[\s>»›]*$/.test(t)) continue;
      const href = a.getAttribute("href");
      if (!href || href === "#" || /^javascript:/i.test(href)) continue;
      let abs; try { abs = urlNoHash(new URL(href, pageUrl).href); } catch (e) { continue; }
      if (id && abs.indexOf(id) < 0) continue;
      if (abs.replace(/\?.*$/, "") === urlNoHash(pageUrl).replace(/\?.*$/, "")) continue;
      return abs;
    }
    return null;
  }

  const CN_NUM = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  function chapterNo(name) {
    const m = String(name).match(/第\s*([0-9]+|[零〇一二两三四五六七八九十百千]+)\s*[章节回话]/);
    if (!m) return NaN;
    if (/^[0-9]+$/.test(m[1])) return parseInt(m[1], 10);
    let total = 0, cur = 0;
    for (const ch of m[1]) {
      if (ch in CN_NUM) cur = CN_NUM[ch];
      else if (ch === "十") { total += (cur || 1) * 10; cur = 0; }
      else if (ch === "百") { total += (cur || 1) * 100; cur = 0; }
      else if (ch === "千") { total += (cur || 1) * 1000; cur = 0; }
    }
    return total + cur;
  }
  // 顺序有多「顺」：相邻两章章号递增的对数 − 递减的对数
  function orderScore(list) {
    let up = 0, down = 0, prev = NaN;
    for (const c of list) {
      const n = chapterNo(c.name);
      if (isNaN(n)) continue;
      if (!isNaN(prev)) { if (n > prev) up++; else if (n < prev) down++; }
      prev = n;
    }
    return { up, down };
  }
  // 去重并理顺顺序。重复的章节（页面顶上的「最新章节」块）留哪一处，看哪种留法顺序更顺。
  function tidyChapters(links) {
    const dedupe = keepLast => {
      const seen = new Set(), out = [];
      const arr = keepLast ? links.slice().reverse() : links;
      for (const c of arr) { const k = c.url.replace(/^https?:/, ""); if (seen.has(k)) continue; seen.add(k); out.push(c); }
      return keepLast ? out.reverse() : out;
    };
    const settle = list => {
      let sc = orderScore(list);
      // 开头残留的「最新章节」块：一小段连着倒数的章号（370、369、368…），后面才是从头开始的正式目录
      if (list.length > 12) {
        let k = 0;
        while (k < 30 && k + 1 < list.length) {
          const x = chapterNo(list[k].name), y = chapterNo(list[k + 1].name);
          if (isNaN(x) || isNaN(y) || !(x > y && x - y <= 3)) break;
          k++;
        }
        if (k < 30 && k + 1 < list.length) {       // 连数 30 个还在倒数，那是整本倒序的目录，不是「最新章节」小块
          const headLow = chapterNo(list[k].name), after = chapterNo(list[k + 1].name);
          if (!isNaN(headLow) && !isNaN(after) && after < headLow) {
            const head = list.slice(0, k + 1).reverse();
            list = list.slice(k + 1).concat(head);
            sc = orderScore(list);
          }
        }
      }
      if (sc.down > sc.up * 2 && sc.down >= 3) { list = list.slice().reverse(); sc = orderScore(list); }   // 整个目录是倒着排的
      return { list, sc };
    };
    const ra = settle(dedupe(true)), rb = settle(dedupe(false));
    const list = (rb.sc.up - rb.sc.down) > (ra.sc.up - ra.sc.down) ? rb.list : ra.list;
    return list.map((c, i) => ({ num: i + 1, name: c.name, url: c.url, state: "可导", pick: true }));
  }

  // 读出整本书的完整目录：先看本页；有「完整目录」链接就跟过去；有分页就把每页都读回来
  async function loadCatalog(get, doc, pageUrl, onProgress) {
    let links = chapterLinksOf(doc, pageUrl);
    let catDoc = doc, catUrl = pageUrl, keep = [];
    const full = fullCatalogLink(doc, pageUrl);
    if (full) {
      try {
        const r = await get(full);
        const l2 = chapterLinksOf(r.doc, full);
        const more = catalogPagesOf(r.doc, full).length > 1 || nextCatalogPage(r.doc, full);
        if (l2.length > links.length || (more && l2.length >= 5)) {
          // 简介页上已有的那几十章也留着（有的站「更多章节」是从第 2 页开始的），后面统一去重理顺
          keep = links; links = l2; catDoc = r.doc; catUrl = full;
        }
      } catch (e) { }
    }
    const pages = catalogPagesOf(catDoc, catUrl, links.length ? links[0].shape : "");
    let all = [];
    if (pages.length > 1) {
      // 下拉框给出了全部分页：按它的顺序拼。已经读过的页（简介页、当前目录页）直接用，其余几页一起读
      const norm = u => urlNoHash(u).replace(/^https?:/, "").replace(/\/$/, "");
      const have = new Map();
      if (keep.length) have.set(norm(pageUrl), keep);
      have.set(norm(catUrl), links);
      const got = pages.map(u => have.get(norm(u)) || null);
      const todo = []; got.forEach((g, i) => { if (!g) todo.push(i); });
      let next = 0, done = 0;
      const worker = async () => {
        while (next < todo.length) {
          const i = todo[next++];
          try { got[i] = chapterLinksOf((await get(pages[i])).doc, pages[i]); } catch (e) { got[i] = []; }
          done++; if (onProgress) onProgress(done, todo.length);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      // 没出现在下拉框里的已读页（少见）放最前
      const inSel = new Set(pages.map(norm));
      if (keep.length && !inSel.has(norm(pageUrl))) all = all.concat(keep);
      if (!inSel.has(norm(catUrl))) all = all.concat(links);
      for (const g of got) if (g) all = all.concat(g);
    } else {
      all = keep.concat(links);
      // 只有「下一页」：一页页跟下去
      let d = catDoc, u = catUrl; const seen = new Set([urlNoHash(catUrl)]);
      for (let i = 0; i < 120; i++) {
        const nx = nextCatalogPage(d, u);
        if (!nx || seen.has(nx)) break;
        seen.add(nx);
        let r; try { r = await get(nx); } catch (e) { break; }
        const l = chapterLinksOf(r.doc, nx);
        if (!l.length) break;
        all = all.concat(l); d = r.doc; u = nx;
        if (onProgress) onProgress(i + 2, 0);
      }
    }
    return tidyChapters(all);
  }
  /*CATALOG-END*/

  const RULE_BIQUGE = {
    name: "笔趣阁通用",

    /* 解析搜索结果页 */
    search(doc, baseUrl) {
      const results = [];
      // 多种常见搜索结果布局
      let items = doc.querySelectorAll(".novelslist2 li, .result-list .result-item, .bookbox, #sitembox .bookbox");
      if (!items.length) items = doc.querySelectorAll("#main .grid tr:not(:first-child), #main table tbody tr");
      if (!items.length) items = doc.querySelectorAll(".search-list li, .search-result-list li, #main li");
      // 兜底：body 下的结构性 div
      if (!items.length) items = doc.querySelectorAll("#content .item, .book-list .item, .result .item");

      for (const item of items) {
        const a = item.querySelector("a[href]");
        if (!a) continue;
        const href = a.getAttribute("href");
        if (!href || href === "#" || href === "/") continue;
        const title = cleanStr(a.textContent);
        if (!title || title.length > 60) continue;

        let author = "";
        for (const sel of [".s4", ".author", "[class*=author]", "span:nth-child(3)", "td:nth-child(3)"]) {
          const e = item.querySelector(sel);
          if (e) { author = cleanStr(e.textContent).replace(/^作者[：:]\s*/, ""); break; }
        }

        let latest = "";
        for (const sel of [".s3 a", ".update a", "[class*=latest]", "[class*=update]", "td:nth-child(2) a"]) {
          const e = item.querySelector(sel);
          if (e) { latest = cleanStr(e.textContent); break; }
        }

        let bookUrl;
        try { bookUrl = new URL(href, baseUrl).href; } catch (e) { continue; }

        results.push({ title, author, latest, url: bookUrl });
      }
      return results;
    },

    /* 解析书籍信息页 */
    book(doc, pageUrl) {
      // 书名
      let title = "";
      for (const sel of ["#info h1", ".book-info h1", ".bookname h1", "h1.booktitle", ".book_name h1", "#maininfo h1"]) {
        const e = doc.querySelector(sel);
        if (e && e.textContent.trim().length < 60) { title = cleanStr(e.textContent); break; }
      }
      if (!title) {
        const h1 = doc.querySelector("h1, h2.title, .title");
        if (h1 && h1.textContent.trim().length < 60) title = cleanStr(h1.textContent);
      }
      // 再兜底：用 <title> 标签，砍掉"_最新章节/_笔趣阁/_站名"之类后缀
      if (!title) {
        const dt = cleanStr((doc.querySelector("title") || {}).textContent || "");
        if (dt) title = dt.split(/[_\-—|（(]/)[0].replace(/最新章节|全文阅读|在线阅读|免费阅读|小说/g, "").trim().slice(0, 40);
      }

      // 作者
      let author = "";
      for (const sel of ["#info p", "#info .small span", ".book-info .author", "#maininfo p", ".book_info span", "#info span"]) {
        const e = doc.querySelector(sel);
        if (e) {
          const t = cleanStr(e.textContent);
          const m = t.match(/作者[：:]\s*(\S+)/);
          if (m) { author = m[1]; break; }
        }
      }

      // 简介
      let intro = "";
      for (const sel of ["#intro", ".book-intro", ".intro", "#bookintro", ".book_intro", "#intro p"]) {
        const e = doc.querySelector(sel);
        if (e) { intro = textOf(e).slice(0, 2000); break; }
      }

      // 状态、字数
      let status = "", words = "";
      const infoText = (doc.querySelector("#info") || doc.querySelector(".book-info") || doc.querySelector("#maininfo") || {}).textContent || "";
      if (/连载/.test(infoText)) status = "连载中";
      else if (/完结|完本/.test(infoText)) status = "已完结";
      const wm = infoText.match(/([\d.]+)\s*万字/);
      if (wm) words = wm[1] + " 万字";

      // 目录
      const chapters = [];
      const seenUrl = new Set();
      const pushCh = (href, name) => {
        if (!href || href === "#" || /^javascript:/.test(href)) return;
        name = cleanStr(name);
        if (!name || name.length > 80) return;
        if (/展开|查看更多|点击加载|最新章节|^目录$|书架|首页|下一页|上一页|书签|评论|报错|加入/.test(name)) return;
        let chUrl; try { chUrl = new URL(href, pageUrl).href; } catch (e) { return; }
        if (seenUrl.has(chUrl)) return;
        seenUrl.add(chUrl);
        chapters.push({ num: chapters.length + 1, name, url: chUrl, state: "可导", pick: true });
      };

      let links = doc.querySelectorAll("#list dd a, .listmain dd a, #chapterList a, .chapter-list a, .list-chapter a, #list-chapterAll dd a, .catalog a, .mulu a, .chapterlist a, .section-list a, .book_list a, .booklist a, .list_xm a");
      if (!links.length) links = doc.querySelectorAll("#list a, .listmain a, .zjlist a, #chapterlist a, .catalog a, dd a");
      for (const a of links) pushCh(a.getAttribute("href"), a.textContent);

      // 通用兜底1：按 URL 里的书号把"像章节"的链接都收进来，不管容器叫什么
      if (chapters.length < 5) {
        const bookId = (pageUrl.match(/\/(\d{3,})(?:[\/_.]|$)/) || [])[1];
        if (bookId) {
          chapters.length = 0; seenUrl.clear();
          for (const a of doc.querySelectorAll("a[href]")) {
            const href = a.getAttribute("href"); if (!href) continue;
            let abs; try { abs = new URL(href, pageUrl).href; } catch (e) { continue; }
            if (abs.indexOf(bookId) < 0 || abs.replace(/[#?].*$/, "") === pageUrl.replace(/[#?].*$/, "")) continue;
            const name = cleanStr(a.textContent);
            if (name && name.length <= 60 && /[第章节回话卷]|\d/.test(name)) pushCh(href, name);
          }
        }
      }
      // 通用兜底2：书号也没用（如字母书号）时，按"章节样式文字"抓同站链接
      if (chapters.length < 5) {
        let origin; try { origin = new URL(pageUrl).origin; } catch (e) { origin = ""; }
        const cand = [];
        for (const a of doc.querySelectorAll("a[href]")) {
          const href = a.getAttribute("href"); if (!href || /^(javascript|#)/.test(href)) continue;
          let abs; try { abs = new URL(href, pageUrl).href; } catch (e) { continue; }
          if (origin && abs.indexOf(origin) !== 0) continue;                // 同站
          if (abs.replace(/[#?].*$/, "") === pageUrl.replace(/[#?].*$/, "")) continue;
          const name = cleanStr(a.textContent);
          // 文字像章节：第N章 / N、第N / 序章楔子番外
          if (name && name.length <= 50 && /^(第\s*[0-9零〇一二两三四五六七八九十百千]+\s*[章节回话卷篇]|[0-9]{1,4}[\.、\s　]|序[章幕]?|楔子|引子|番外)/.test(name))
            cand.push({ href, name });
        }
        if (cand.length >= 5) { chapters.length = 0; seenUrl.clear(); for (const c of cand) pushCh(c.href, c.name); }
      }

      return { title, author, intro, status, words, chapters };
    },

    /* 解析章节正文 */
    chapter(doc) {
      let content = null;
      for (const sel of ["#content", "#chaptercontent", "#novelcontent", ".novelcontent", ".content",
        "#BookText", ".chapter_content", ".read-content", "#htmlContent", "#TextContent", "#chapter_content",
        "#nr1", "#nr", ".nr_nr", "#booktext", ".article-content", ".articlecontent", "#txt", ".txtnav", ".neirong"]) {
        content = doc.querySelector(sel);
        if (content && content.textContent.trim().length > 100) break;
        content = null;
      }
      if (!content) content = readabilityBlock(doc);   // 选择器没匹配到 → 通用提取兜底
      if (!content) return { text: "" };

      // 删广告、脚本、导航
      content.querySelectorAll(
        "script, style, .ads, .ad, [class*=adsbygoogle], [class*=recommend], " +
        "[class*=share], iframe, ins, [class*=bottem], [class*=readinline], " +
        ".copy, .chapter-nav, .page-nav"
      ).forEach(n => n.remove());

      // 删掉带广告特征的链接
      content.querySelectorAll("a").forEach(n => {
        const t = n.textContent.trim();
        if (t.length < 5 || /笔趣|下一|上一|返回|目录|www\.|\.com|\.net|\.cc|首页|书架/.test(t)) n.remove();
      });

      let text = textOf(content);

      // 清除常见广告水印
      const adPatterns = [
        /笔趣阁.{0,30}(?:更新|最快|首发|www|biquge)/gi,
        /手机端.{0,40}阅读/g,
        /本章未完.{0,30}(?:点击|请翻)/g,
        /请记住.{0,80}(?:网址|地址|域名)/g,
        /最新网址.{0,60}/g,
        /天才一秒记住.{0,80}/g,
        /一秒记住.{0,80}/g,
        /(?:https?:\/\/)?(?:www\.)?[\w-]+\.(?:com|net|cc|la|so|xyz|cx|me)\/?/gi,
        /本站网址.{0,60}/g,
        /百度搜索.{0,40}/g,
        /推荐阅读.{0,80}/g,
        /收藏本站.{0,40}/g,
        /加入书签.{0,20}/g,
        /请退出浏览器阅读模式.{0,40}/g,
        /教你如何设置阅读页面.{0,20}/g,
        /【本章有错误.{0,20}/g,
        /^.{0,30}（第\s*\d+\s*页）\s*$/gm,
        /^.{0,6}如果章节错误.{0,20}$/gm,
        /^\s*第\s*[（(]\s*\d+\s*\/\s*\d+\s*[）)]\s*页\s*$/gm,
        /^\s*[（(]\s*页\s*[）)]\s*$/gm,
        /^\s*[（(]?本章完[）)]?\s*$/gm,
      ];
      for (const p of adPatterns) text = text.replace(p, "");
      // 正文后面拖着的「热门小说 / 推荐阅读」书单：只在靠后的位置出现时才砍，免得误伤正文
      const tail = text.search(/\n\s*(热门小说|推荐阅读|相关推荐|猜你喜欢|最新小说|新书推荐)\s*\n/);
      if (tail > text.length * 0.6) text = text.slice(0, tail);
      text = text.replace(/\n{3,}/g, "\n\n").trim();

      return { text };
    }
  };

  const RULES = { biquge: RULE_BIQUGE };

  /* ============================================================
     源站配置
     ============================================================ */

  // 默认源站：域名经常变，打不开就到"密钥"里改地址或用"测试搜索"找对路径。
  // 搜索路径按笔趣阁家族最常见的几种格式预设，可能需要按站点微调。
  const DEFAULT_SOURCES = [
    { id: "bixia", name: "笔下文学", base: "https://www.bixia01.cc", searchPath: "/s?q={kw}", type: "biquge", enabled: true },
    { id: "18shuw", name: "18书屋", base: "https://www.18shuw.com", searchPath: "/search.php?keyword={kw}", type: "biquge", enabled: true },
    { id: "69shuba", name: "69书吧", base: "https://www.69shuba.cx", searchPath: "/modules/article/search.php?searchkey={kw}", type: "biquge", enabled: true },
    { id: "biquge", name: "笔趣阁", base: "https://www.biqg.cc", searchPath: "/s?q={kw}", type: "biquge", enabled: true },
  ];

  let sources = [];
  try {
    const saved = JSON.parse(localStorage.getItem("sf:websrc") || "null");
    sources = Array.isArray(saved) && saved.length ? saved : DEFAULT_SOURCES.map(s => Object.assign({}, s));
  } catch (e) {
    sources = DEFAULT_SOURCES.map(s => Object.assign({}, s));
  }
  function saveSources() {
    try { localStorage.setItem("sf:websrc", JSON.stringify(sources)); } catch (e) { }
  }

  /* ============================================================
     搜索引擎
     ============================================================ */

  // 笔趣阁家族常见的搜索路径，配置路径搜不到时按顺序再试
  const FALLBACK_PATHS = [
    "/s?q={kw}", "/search.php?keyword={kw}", "/search.php?q={kw}",
    "/modules/article/search.php?searchkey={kw}", "/search.html?q={kw}", "/search/{kw}.html"
  ];

  /* ---------- 搜索引擎"找书"：像浏览器那样搜，拿到各站的书页链接 ---------- */

  // 跳过搜索引擎自己和明显无关的大站（按域名后缀匹配，含 page.sm.cn、ubook.reader.qq.com 这类子域）
  const BAD_DOMAINS = ["bing.com", "microsoft.com", "msn.com", "live.com", "baidu.com", "google.com", "google.com.hk", "sogou.com", "so.com", "haosou.com", "360.cn", "zhihu.com", "weibo.com", "douban.com", "bilibili.com", "jd.com", "taobao.com", "tmall.com", "qq.com", "163.com", "sina.com.cn", "csdn.net", "xiaohongshu.com", "toutiao.com", "sm.cn", "uc.cn", "quark.cn", "apple.com", "youtube.com", "facebook.com", "zimgs.cn", "alicdn.com", "w3.org", "gov.cn"];
  function isBadHost(host) {
    host = (host || "").toLowerCase();
    return BAD_DOMAINS.some(d => host === d || host.endsWith("." + d));
  }
  const BTN_WORDS = /^(开始阅读|立即阅读|免费阅读|在线阅读|点击阅读|章节目录|全部章节|最新章节|查看目录|目录|阅读|下载|txt下载|更多|详情)$/;

  // 各搜索引擎的跳转链：真实地址藏在参数里，解出来（夸克结果多是直链，这里主要给 Bing/搜狗用）
  function resolveRedirect(href) {
    if (!href) return href;
    if (/bing\.com\/ck\/a/i.test(href)) {
      try {
        const raw = new URL(href).searchParams.get("u") || "";
        if (/^a1/.test(raw)) { const d = atob(raw.slice(2).replace(/-/g, "+").replace(/_/g, "/")); if (/^https?:\/\//i.test(d)) return d; }
      } catch (e) { }
    }
    try {
      const u = new URL(href, "https://_/");
      for (const k of ["url", "u", "target", "to", "link", "dest"]) {
        let v = u.searchParams.get(k);
        if (v) { try { v = decodeURIComponent(v); } catch (e) { } if (/^https?:\/\//i.test(v)) return v; }
      }
    } catch (e) { }
    return href;
  }

  // 清洗结果标题：优先取《…》，否则砍掉"最新章节…"、结尾的 _www.域名 / 书城名
  function cleanSerpTitle(t) {
    t = cleanStr(t);
    const m = t.match(/《([^》]{2,40})》/);
    if (m) return m[1];
    t = t.split(/最新章节|免费阅读|全文阅读|在线阅读|，|,/)[0];
    t = t.replace(/[_\-\s]+(www\.|m\.|wap\.)?[a-z0-9.-]+\.(com|cc|net|la|cn|org|xyz|me)\s*$/i, "");
    t = t.replace(/[_\-\s]+(晋江文学城|格格党|[0-9A-Za-z一-龥]{1,6}书屋)\s*$/, "");
    return t.replace(/^[\s_\-|·]+|[\s_\-|·]+$/g, "").slice(0, 40);
  }

  // 书的分组键：域名 + 路径里第一个长数字段（书号），把同一本书的多个链接归并
  function bookKey(host, path) {
    const ids = (path || "").match(/\d{3,}/);
    return host.replace(/^www\./, "") + "|" + (ids ? ids[0] : (path || ""));
  }

  // 解析搜索结果页：按书分组，每本取一个干净标题 + 最短的那个链接（通常是目录页）
  // 逻辑已用夸克真实结果页在手机上验证通过
  function parseSerp(doc, engineHost, keyword) {
    const groups = new Map();
    for (const a of doc.querySelectorAll("a[href]")) {
      let href = resolveRedirect(a.getAttribute("href") || "");
      if (!/^https?:\/\//i.test(href)) continue;
      let u; try { u = new URL(href); } catch (e) { continue; }
      const host = u.hostname;
      if (engineHost && host.indexOf(engineHost) >= 0) continue;
      if (isBadHost(host)) continue;
      const title = cleanSerpTitle(a.textContent);
      const key = bookKey(host, u.pathname);
      let g = groups.get(key);
      if (!g) { g = { title: "", urls: [], host: host.replace(/^www\./, "") }; groups.set(key, g); }
      if (g.urls.indexOf(href) < 0) g.urls.push(href);
      // 只把"像书名、且跟搜索词沾边"的标题当作本组标题，字典/按钮/不相关的忽略
      if (title && !BTN_WORDS.test(title) && title.length >= 4 && relevant(title, keyword) && title.length > g.title.length)
        g.title = title;
    }
    const out = [];
    for (const g of groups.values()) {
      if (!g.title) continue;
      const url = g.urls.slice().sort((a, b) => a.length - b.length)[0];
      out.push({ title: g.title, url, domain: g.host });
    }
    return out;
  }

  const isCaptcha = h => /punish|captcha|x5sec|_____tmd_____|滑动验证|拖动滑块|人机验证/i.test(h || "");
  // 搜索结果页就绪：页面上已经有一批站外链接，且不在验证页上
  const SERP_READY = "document.querySelectorAll('a[href^=http]').length>15&&!/punish|captcha/.test(location.href)";

  function verifyError(eng, url) {
    const e = new Error(eng.name + "要你先过一下人机验证（跟浏览器里偶尔弹的滑块一样）。点下面的按钮滑一下，之后就能正常搜了。");
    e.needVerify = true; e.verifyUrl = url; e.engName = eng.name;
    return e;
  }

  // 抓一页搜索结果。先走快的直连；第一页如果被挡，就按「真浏览器」的路子一层层来：
  // 清掉 App 里存的旧 cookie 重新拿会话 → 用隐藏的真浏览器打开 → 还不行就请你亲手过一次验证。
  async function fetchEngPage(eng, url, keyword, first) {
    let doc, html = "", results = [];
    const raw = async () => {
      try { ({ doc, html } = await fetchPage(url, 12000, UA, false)); results = parseSerp(doc, eng.host, keyword); }
      catch (e) { html = ""; results = []; }
    };
    const rendered = async () => {
      try { ({ doc, html } = await fetchRendered(url, UA, 14000, SERP_READY)); results = parseSerp(doc, eng.host, keyword); }
      catch (e) { }
    };
    if (eng.render && NATIVE) await rendered(); else await raw();
    if (results.length || !first) return results;

    if (NATIVE) {
      if (isCaptcha(html) && eng.warmup) {
        // App 里存的旧 cookie 可能已经被标记，清掉重新拿一个干净的会话再试
        try { await Capacitor.nativePromise("AppTools", "logout", { url: eng.warmup, domain: "." + eng.host }); } catch (e) { }
        try { await fetchPage(eng.warmup, 10000, UA, false); } catch (e) { }
        await raw();
        if (results.length) return results;
      }
      if (!eng.render) { await rendered(); if (results.length) return results; }
    }
    if (isCaptcha(html)) throw verifyError(eng, url);
    return results;
  }

  async function searchViaEngine(keyword) {
    const eng = ENG();
    const q = eng.quote ? '"' + keyword + '" 小说' : keyword + " 小说";
    const pages = eng.pages || 1;
    const pageUrl = p => eng.base + encodeURIComponent(q) + (eng.pageParam && p > 1 ? eng.pageParam + p : "");

    // 还没有这个引擎的会话 cookie 时，先像浏览器一样逛一下首页拿到它；已经有了就直接搜
    if (eng.warmup) {
      let has = !NATIVE;
      if (NATIVE) {
        try { const c = await Capacitor.nativePromise("AppTools", "cookieNames", { url: eng.warmup }); has = !!(c && c.names && c.names.length); }
        catch (e) { has = false; }
      }
      if (!has) { try { await fetchPage(eng.warmup, 10000, UA, false); } catch (e) { } }
    }

    // 后面几页顺序抓，空了就停
    let all = await fetchEngPage(eng, pageUrl(1), keyword, true);
    for (let p = 2; p <= pages; p++) {
      await sleep(500 + Math.random() * 400);
      let rs = [];
      try { rs = await fetchEngPage(eng, pageUrl(p), keyword, false); } catch (e) { break; }
      if (!rs.length) break;
      all = all.concat(rs);
    }
    // 跨页去重（按书页链接）
    const seen = new Set(), out = [];
    for (const r of all) { if (seen.has(r.url)) continue; seen.add(r.url); out.push(r); }
    return out.map(r => ({
      title: r.title, url: r.url, author: "", latest: "",
      source: { name: r.domain, base: new URL(r.url).origin, type: "biquge", engine: true }
    }));
  }

  // 结果链接可能落在简介页（有"章节目录""开始阅读"按钮），找出进一层的目录链接
  function findCatalogLink(doc, base) {
    for (const a of doc.querySelectorAll("a[href]")) {
      const t = (a.textContent || "").trim();
      if (/章节目录|全部章节|查看目录|开始阅读|^目录$/.test(t)) {
        const href = a.getAttribute("href");
        if (href && href !== "#") { try { return new URL(href, base).href; } catch (e) { } }
      }
    }
    return null;
  }

  async function searchOne(src, keyword) {
    const rule = RULES[src.type || "biquge"];
    if (!rule) return [];
    const base = src.base.replace(/\/+$/, "");
    // 配置路径优先；域名活着但没搜到时，再试最多 2 个常见路径（最多 3 条，保证够快）
    const paths = [src.searchPath];
    for (const p of FALLBACK_PATHS) { if (paths.length >= 3) break; if (!paths.includes(p)) paths.push(p); }

    for (let i = 0; i < paths.length; i++) {
      const url = base + paths[i].replace("{kw}", encodeURIComponent(keyword));
      let doc;
      try {
        doc = (await fetchSmart(url)).doc;
      } catch (e) {
        // 第一条路径就连不上/超时/被拦 → 域名多半是死的，立刻放弃，不再逐条干等
        if (i === 0) throw e;
        continue;   // 域名活着、只是这条路径不对，试下一条
      }
      const results = rule.search(doc, src.base);
      if (results.length) return results.map(r => Object.assign(r, { source: src }));
    }
    return [];
  }

  /* ============================================================
     书籍详情与章节下载
     ============================================================ */

  async function loadWebBook(source, url, fallbackTitle, preDoc, quick, onProgress) {
    // quick：只走直连、限时短，不动用浏览器内核（给「点一下马上出目录」用）
    const rule = RULES[source.type || "biquge"];
    if (!rule) throw new Error("不支持的源站类型");
    const get = quick ? (u => fetchPage(u, 9000)) : fetchSmart;
    let doc = preDoc;
    if (!doc) { const r0 = await get(url); doc = r0.doc; if (r0.url) url = r0.url; }   // 用跳转后的真实网址算章节链接
    let book = rule.book(doc, url);          // 书名、作者、简介；目录用下面通用的办法读
    let chapters = [];
    try { chapters = await loadCatalog(get, doc, url, onProgress); } catch (e) { chapters = []; }
    if (chapters.length >= 3 && chapters.length >= book.chapters.length * 0.5) book.chapters = chapters;
    // 还没读到目录时，顺着「章节目录」「开始阅读」再进一层
    if (!book.chapters.length) {
      const link = findCatalogLink(doc, url);
      if (link && link !== url) {
        try {
          const r2 = await get(link);
          let c2 = await loadCatalog(get, r2.doc, link, onProgress);
          if (!c2.length) c2 = rule.book(r2.doc, link).chapters;
          if (c2.length) { book.chapters = c2; url = link; }
        } catch (e) { }
      }
    }
    // 页面上读到的书名跟搜的对不上（比如读成了「小说简介」）就用搜索结果里的书名
    const fb = cleanStr(fallbackTitle);
    if (!book.title || (fb && !relevant(book.title, fb) && !relevant(fb, book.title))) book.title = fb || book.title || "未命名";
    if (!book.chapters.length) throw new Error("这个站没读到章节目录，换结果里别的站试试。");
    book.url = url;
    book.source = source;
    return book;
  }

  // 去掉正文里的翻页标记行，如 "第1/3页"
  function stripPageMark(t) {
    return String(t || "").replace(/[^\n]*第\s*\d+\s*[\/／]\s*\d+\s*页[^\n]*\n?/g, "").trim();
  }
  // 由当前页 URL 推下一页：.../ID/ -> .../ID_2/；.../ID_2/ -> .../ID_3/
  function nextPageUrl(url, page) {
    const m = url.match(/^(.*?\/)(\d+)(?:_\d+)?(\/?(?:\.html?)?)$/i);
    if (!m) return null;
    return m[1] + m[2] + "_" + page + m[3];
  }

  async function downloadChapter(source, chUrl, onPage) {
    const rule = RULES[source.type || "biquge"];
    if (!rule) throw new Error("不支持的源站类型");
    const { doc } = await fetchSmart(chUrl);   // 章节被反爬拦了也用渲染兜底
    let text = rule.chapter(doc).text || "";
    // 多页章节：正文里有"(第N/M页)"就顺着翻页拼接
    const mm = text.match(/第\s*(\d+)\s*[\/／]\s*(\d+)\s*页/);
    const total = mm ? parseInt(mm[2], 10) : 1;
    if (total > 1) {
      if (onPage) onPage(1, total);
      let parts = [stripPageMark(text)];
      for (let p = 2; p <= total && p <= 20; p++) {
        const next = nextPageUrl(chUrl, p);
        if (!next) break;
        if (onPage) onPage(p, total);
        try {
          const r = await fetchSmart(next);
          const t = stripPageMark(rule.chapter(r.doc).text || "");
          if (t) parts.push(t);
        } catch (e) { break; }
        await sleep(200 + Math.random() * 300);
      }
      text = parts.join("\n");
    } else {
      text = stripPageMark(text);
    }
    return { text };
  }

  /* ============================================================
     UI 状态
     ============================================================ */

  let webResults = [];
  let webBook = null;
  let webRun = null;

  const ST = { wait: "·", ok: "✓", fail: "✗", busy: "…" };

  function setWebMsg(id, text, kind) {
    const e = $(id);
    e.textContent = text;
    e.className = "note" + (kind ? " " + kind : "");
    e.hidden = !text;
  }

  /* ============================================================
     统一搜索：一次搜网盘 + 在线站点，结果用标签筛选
     ============================================================ */

  // 原网盘搜索（index.html 里的 doSearch）：搜完结果在全局 PAN 里、渲染到 panBox
  const _origPanSearch = window.doSearch;

  let filter = "all";                 // all | pan | web
  try { filter = localStorage.getItem("sf:filter") || "all"; } catch (e) { }
  let searchDone = false;
  let webVerify = null;               // 引擎要人机验证时：{url, name}
  let searching = false;              // 在线搜索进行中（边搜边出）
  let webErr = [];

  function panCount() {
    try { return (PAN.good ? PAN.good.length : 0) + (PAN.rest ? PAN.rest.length : 0); }
    catch (e) { return 0; }
  }

  function applyFilter() {
    for (const b of document.querySelectorAll("[data-filter]"))
      b.setAttribute("aria-checked", b.dataset.filter === filter);
    if (!searchDone) return;

    const showPan = filter === "all" || filter === "pan";
    const showWeb = filter === "all" || filter === "web";
    // 正在看某本书的详情 / 下载进度时，不被筛选打断
    const inWebDrill = !$("webInfo").hidden || !$("webRun").hidden;

    $("panBox").hidden = !(showPan && panCount() > 0);
    if (!showWeb) {
      $("webBox").hidden = true;
      $("webInfo").hidden = true;
      $("webRun").hidden = true;
    } else if (!inWebDrill) {
      $("webBox").hidden = !(searching || webResults.length > 0 || webErr.length > 0);
    }
  }

  function setFilter(f) {
    filter = f;
    try { localStorage.setItem("sf:filter", f); } catch (e) { }
    applyFilter();
  }

  for (const b of document.querySelectorAll("[data-filter]"))
    b.onclick = () => setFilter(b.dataset.filter);

  // 搜索按钮 / 回车：同时搜两边
  $("doSearch").onclick = doCombinedSearch;
  $("kw").onkeydown = e => { if (e.key === "Enter") doCombinedSearch(); };

  // 粘贴网址直接打开（最稳：绕开搜索引擎，直接抓这个网址的书）
  async function openPastedUrl() {
    let raw = $("webUrl").value.trim();
    if (!raw) return;
    if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
    let origin, host;
    try { const u = new URL(raw); origin = u.origin; host = u.hostname.replace(/^www\./, ""); }
    catch (e) { setWebMsg("webNotice", "网址不对，复制完整的书籍链接再试。", "warn"); $("webNotice").hidden = false; return; }
    searchDone = true;
    openWebBook({ title: host, url: raw, source: { name: host, base: origin, type: "biquge", engine: true } });
  }
  if ($("webOpenUrl")) $("webOpenUrl").onclick = openPastedUrl;
  if ($("webUrl")) $("webUrl").onkeydown = e => { if (e.key === "Enter") openPastedUrl(); };

  // 搜索引擎选择（密钥页）
  if ($("engSel")) {
    $("engSel").value = engineId;
    $("engSel").onchange = () => {
      engineId = $("engSel").value;
      try { localStorage.setItem("sf:engineId", engineId); } catch (e) { }
    };
  }

  // 恢复保存的筛选高亮
  applyFilter();

  async function doCombinedSearch() {
    const kw = $("kw").value.trim();
    if (!kw) { $("searchMsg").textContent = "先输入书名或作者。"; return; }

    $("doSearch").disabled = true;
    $("searchMsg").textContent = "搜索中…";
    $("webInfo").hidden = true;
    $("webRun").hidden = true;

    // 结果区先显示出来，边搜边出：哪个源站先回来就先显示哪个
    searchDone = true;
    searching = true;
    webResults = [];
    webErr = [];
    webVerify = null;
    renderWebResults();
    applyFilter();

    const onProgress = () => { renderWebResults(); applyFilter(); };
    let panDone = false;
    const status = () => {
      $("searchMsg").textContent = "在线站点 " + webResults.length + " 个 · 网盘 "
        + (panDone ? panCount() + " 条" : "搜索中…") + "。用上面的标签切换查看。";
    };

    // 网盘搜索：index.html 的 doSearch 会自己把结果渲染到 panBox（慢，不阻塞在线结果）
    const panP = Promise.resolve()
      .then(() => _origPanSearch && _origPanSearch())
      .catch(() => { })
      .then(() => { panDone = true; status(); applyFilter(); });
    // 在线站点搜索（渐进式）
    const webP = doWebSearchCore(kw, onProgress).catch(e => {
      webErr.push(String((e && e.message) || e));
      onProgress();
    });

    // 在线结果一好就解锁、显示计数，不等慢的网盘搜索
    await webP;
    searching = false;
    $("doSearch").disabled = false;
    status();
    renderWebResults();
    applyFilter();
  }

  /* ============================================================
     在线站点搜索（每个源站一返回就刷新，不等最慢的）
     ============================================================ */

  async function doWebSearchCore(kw, onProgress) {
    const seen = new Set();
    const add = (r) => {
      const key = r.title + "|" + r.url;
      if (seen.has(key)) return;
      seen.add(key);
      webResults.push(r);
    };

    // 主：像浏览器那样用搜索引擎找书（反爬宽松，能绕开小说站的 403）
    try {
      (await searchViaEngine(kw)).forEach(add);
      if (onProgress) onProgress();
    } catch (e) {
      if (e && e.needVerify) {
        // 引擎要人机验证：直接给按钮让你过一下，不再去撞各站（多半也连不上，白等）
        webVerify = { url: e.verifyUrl, name: e.engName };
        webErr.push(e.message);
        if (onProgress) onProgress();
        return;
      }
      webErr.push(ENG().name + "：" + ((e && e.message) || String(e)));
      if (onProgress) onProgress();
    }
    if (webResults.length) return;   // 引擎有结果就不再撞各站了

    // 备用：直接搜各启用的源站（多半会被 403/超时，所以放后面）
    const enabled = sources.filter(s => s.enabled);
    if (!enabled.length) return;
    await Promise.all(enabled.map(async (s) => {
      let rs = [];
      try { rs = await searchOne(s, kw); }
      catch (e) { webErr.push(s.name + "：" + ((e && e.message) || String(e))); }
      rs.forEach(add);
      if (onProgress) onProgress();
    }));
  }

  // 等你从登录/验证页面回到 App（那个页面盖在上面时本页会变成不可见）
  function waitBack() {
    return new Promise(res => {
      let seenHidden = document.hidden, finished = false;
      const end = () => { if (finished) return; finished = true; document.removeEventListener("visibilitychange", on); res(); };
      const on = () => { if (document.hidden) seenHidden = true; else if (seenHidden) end(); };
      document.addEventListener("visibilitychange", on);
      setTimeout(() => { if (!seenHidden) end(); }, 4000);     // 页面根本没盖上来，就别傻等
      setTimeout(end, 10 * 60 * 1000);
    });
  }
  window.sfWaitBack = waitBack;

  // 打开看得见的浏览器让你亲手过一次验证；cookie 留在 App 里，回来自动重搜
  async function doVerify(btn) {
    if (!webVerify) return;
    const v = webVerify;
    btn.disabled = true;
    btn.textContent = "验证页打开中…";
    try {
      await Capacitor.nativePromise("AppTools", "login", {
        url: v.url, ua: UA,
        hint: "按页面提示滑一下验证；看到搜索结果出来后，点右上角「登录好了」。想更稳可以顺手登录" + v.name + "。"
      });
      await waitBack();
    } catch (e) { }
    doCombinedSearch();
  }

  function renderWebResults() {
    const box = $("webList");
    box.textContent = "";
    $("webCount").textContent = webResults.length + " 个";

    if (!webResults.length) {
      if (webVerify) {
        box.append(el("p", "hint", webErr.join("；")));
        const b = el("button", "primary", "去" + webVerify.name + "过一下验证");
        b.onclick = () => doVerify(b);
        box.append(b);
      } else {
        box.append(el("p", "hint",
          searching && !webErr.length ? "搜索中…"
            : searching ? "搜索引擎没搜到，正在直接问各个站…（" + webErr.join("；") + "）"
              : webErr.length ? "没搜到。" + webErr.join("；")
                : "没搜到结果。换个关键词，或到「密钥」里检查、添加源站。"));
      }
    }

    for (const r of webResults) {
      if (r.error) continue;
      const d = el("div", "item");
      const t = el("div", "t");
      t.append(el("span", "tag", r.source.name));
      const a = el("button", "small primary", r.title);
      a.style.cssText = "text-align:left;white-space:normal;min-height:auto;padding:4px 8px;font-size:15px";
      a.onclick = () => openWebBook(r);
      t.append(a);
      d.append(t);

      const sub = [r.author, r.latest].filter(Boolean).join(" · ");
      if (sub) d.append(el("div", "s", sub));
      box.append(d);
    }
  }

  /* ============================================================
     书籍详情与章节选择
     ============================================================ */

  let webLoading = false;
  async function openWebBook(result) {
    if (webLoading) return;                 // 正在打开另一本，忽略重复点击
    webLoading = true;
    // 立刻把详情区显示出来，给出可见的"加载中"反馈并滚动过去，别让用户以为卡死
    $("webRun").hidden = true;
    $("webInfo").hidden = false;
    $("webTitle").textContent = result.title || "加载中…";
    $("webSite").textContent = result.source.name;
    $("webMeta").textContent = "";
    $("webIntro").textContent = "";
    $("webAvail").textContent = "";
    $("webChList").textContent = "";
    $("webFrom").value = $("webTo").value = "";
    $("webNotice").hidden = false;
    $("webInfo").scrollIntoView({ block: "start" });

    // 跳秒计时，让用户看到它在动、还要等多久（慢的站约十几秒）
    let sec = 0;
    const tick = () => setWebMsg("webNotice", "正在抓取《" + (result.title || "") + "》的目录…已 " + sec + " 秒" + (sec >= 6 ? "（这个站较慢，正用浏览器内核加载）" : ""));
    tick();
    const timer = setInterval(() => { sec++; tick(); }, 1000);

    let grabbedHtml = "", pageUrl = result.url;
    try {
      // 先直接读（开着 VPN 也会绕开它直连，一般一两秒就有目录）；读不到再打开网页让你自己点
      let quick = null;
      try { quick = await loadWebBook(result.source, result.url, result.title, null, true); } catch (e) { quick = null; }
      const partial = quick && quick.chapters.length < 15 ? quick : null;   // 章数太少多半只是「最新章节」那几条
      if (quick && !partial) {
        webBook = quick;
      } else if (NATIVE) {
        // 像浏览器一样：直接把这个结果的网页打开给你看，你点「下载这本书」再读目录
        clearInterval(timer);
        setWebMsg("webNotice", "已打开《" + (result.title || "") + "》的网页。看到目录后点右上角「下载这本书」。");
        const r = await Capacitor.nativePromise("AppTools", "browse", {
          url: result.url, ua: UA, label: "下载这本书",
          hint: "这就是搜到的网页。看到章节目录后点右上角「下载这本书」；如果这页是正文或简介，先在页面里点进「目录」再点。"
        });
        if (!r || r.cancelled || !r.data) {       // 你没点下载就关了
          if (partial) { webBook = partial; showWebBook(); return; }    // 直连读到过一些章节，就先用它
          $("webInfo").hidden = true;
          return;
        }
        grabbedHtml = decode(Uint8Array.from(atob(r.data), c => c.charCodeAt(0)));
        pageUrl = r.url || result.url;
        if (/net::ERR_|id="main-frame-error"/.test(grabbedHtml)) {
          grabbedHtml = "";
          if (partial) { webBook = partial; showWebBook(); return; }
          throw new Error("这个网页在 App 内的浏览器里打不开（开着 VPN 时常见）。");
        }
        setWebMsg("webNotice", "正在读目录…");
        const doc = new DOMParser().parseFromString(grabbedHtml, "text/html");
        let src = result.source;
        try { src = Object.assign({}, result.source, { base: new URL(pageUrl).origin, name: new URL(pageUrl).hostname.replace(/^www\./, "") }); } catch (e) { }
        webBook = await loadWebBook(src, pageUrl, result.title, doc);
      } else {
        webBook = await loadWebBook(result.source, result.url, result.title);
      }
      clearInterval(timer);
      showWebBook();
    } catch (e) {
      clearInterval(timer);
      // 你眼前那一页都读不出目录：自动把它存下来，开发者可以直接照着这页改
      if (grabbedHtml && NATIVE) {
        try {
          let host = "site"; try { host = new URL(pageUrl).hostname.replace(/^www\./, ""); } catch (e2) { }
          await Capacitor.nativePromise("AppTools", "save", { name: "调试_" + host + "_" + Date.now() + ".html", mime: "text/html", text: "<!-- " + pageUrl + " -->\n" + grabbedHtml });
        } catch (e2) { }
      }
      setWebMsg("webNotice", "这个站没打开：" + ((e && e.message) || e) + " 换搜索结果里别的站试试。", "warn");
      $("webTitle").textContent = result.title || "加载失败";
      $("webAvail").textContent = "";
      // 打不开时直接给出一键按钮：抓这个站源码（发开发者调）、复制网址。不用手动找/粘网址
      const box = $("webChList"); box.textContent = "";
      const row = el("div", "row");
      const grab = el("button", "small primary", "抓这个站源码（发给开发者）");
      grab.onclick = async () => {
        grab.disabled = true; grab.textContent = "抓取中…";
        const msg = await grabSource(result.url);
        grab.textContent = msg; setTimeout(() => { grab.textContent = "抓这个站源码（发给开发者）"; grab.disabled = false; }, 6000);
      };
      const cp = el("button", "small", "复制网址");
      cp.onclick = async () => { try { await navigator.clipboard.writeText(result.url); cp.textContent = "已复制"; } catch (e2) { cp.textContent = result.url; } };
      row.append(grab, cp); box.append(row);
      box.append(el("p", "hint", "网址：" + result.url));
    } finally {
      clearInterval(timer);
      webLoading = false;
    }
  }

  function showWebBook() {
    const b = webBook;
    $("webTitle").textContent = b.title;
    $("webSite").textContent = b.source.name;
    $("webMeta").textContent = [b.author && "作者：" + b.author, b.status, b.words, "目录 " + b.chapters.length + " 章"].filter(Boolean).join(" · ");
    $("webIntro").textContent = b.intro || "（没有简介）";
    $("webAvail").textContent = "共 " + b.chapters.length + " 章可下载。";
    setWebMsg("webNotice", "", "");

    const first = b.chapters[0] ? b.chapters[0].num : 1;
    const last = b.chapters[b.chapters.length - 1] ? b.chapters[b.chapters.length - 1].num : first;
    $("webFrom").value = first;
    $("webTo").value = last;
    $("webFrom").max = $("webTo").max = last;
    $("webAddShelf").textContent = "加入书架";

    drawWebPicks();
    $("webBox").hidden = true;        // 详情替换掉结果列表
    $("webInfo").hidden = false;
    $("webInfo").scrollIntoView({ block: "start" });
  }

  function drawWebPicks() {
    const b = webBook, box = $("webChList");
    box.textContent = "";
    const frag = document.createDocumentFragment();
    b.chapters.forEach((c, i) => {
      const row = el("label", "ck nocmt");
      const pk = el("input");
      pk.type = "checkbox";
      pk.checked = !!c.pick;
      pk.dataset.i = i;
      pk.setAttribute("aria-label", "下载 " + c.name);
      const nm = el("span", "nm", c.num + "  " + c.name);
      row.append(pk, nm);
      frag.append(row);
    });
    box.append(frag);
    countWebRange();
  }

  $("webChList").addEventListener("change", e => {
    const t = e.target;
    if (!t.dataset || t.dataset.i === undefined || !webBook) return;
    webBook.chapters[+t.dataset.i].pick = t.checked;
    countWebRange();
  });

  function webPicked() { return webBook ? webBook.chapters.filter(c => c.pick) : []; }

  function countWebRange() {
    if (!webBook) return;
    const p = webPicked();
    $("webRange").textContent = "已选 " + p.length + " 章。";
    $("webStart").disabled = !p.length;
  }

  function setWebAll(fn) {
    if (!webBook) return;
    webBook.chapters.forEach(c => fn(c));
    drawWebPicks();
  }

  $("webPickAll").onclick = $("webPickAll2").onclick = () => setWebAll(c => { c.pick = true; });
  $("webPickNone").onclick = $("webPickNone2").onclick = () => setWebAll(c => { c.pick = false; });
  $("webPickRange").onclick = () => {
    const f = +$("webFrom").value || 1, t = +$("webTo").value || 1e9;
    const lo = Math.min(f, t), hi = Math.max(f, t);
    setWebAll(c => { c.pick = c.num >= lo && c.num <= hi; });
  };

  $("webBackList").onclick = () => {
    if (webRun && webRun.active) return;
    $("webInfo").hidden = true;
    $("webRun").hidden = true;
    applyFilter();                    // 回到结果列表，遵守当前筛选
  };

  /* ============================================================
     加入书架（只存目录，不含正文）
     ============================================================ */

  $("webAddShelf").onclick = async () => {
    if (!webBook) return;
    const b = webBook;
    const lines = [
      b.title,
      "作者：" + (b.author || "未知") + "　来源：" + b.source.name + "　" + b.url,
      [b.status, b.words, "目录 " + b.chapters.length + " 章"].filter(Boolean).join(" · ")
    ];
    if (b.intro) lines.push("简介：\n" + b.intro);
    lines.push("目录：\n" + b.chapters.map(c => c.num + " " + c.name).join("\n"));
    try {
      await bookAdd(b.title, lines.join("\n\n") + "\n", "web-" + b.source.id + "-" + btoa(b.url).slice(0, 20),
        { kind: "catalog", platform: b.source.name, url: b.url, author: b.author, chapters: b.chapters.length });
      $("webAddShelf").textContent = "已在书架";
      setWebMsg("webNotice", "已加入书架。", "ok");
      try { await loadBooks(); } catch (e) { }
    } catch (e) {
      setWebMsg("webNotice", "没加进去：" + ((e && e.message) || e), "warn");
    }
  };

  /* ============================================================
     下载流程
     ============================================================ */

  $("webStart").onclick = () => {
    if (!webBook) return;
    const list = webPicked();
    if (!list.length) { setWebMsg("webNotice", "先勾选要下载的章节。", "warn"); return; }

    webRun = {
      book: webBook,
      list: list.map(c => Object.assign({}, c, { st: "wait", text: "", err: "" })),
      next: 0, active: false, stop: false, savedId: null
    };
    $("webInfo").hidden = true;
    $("webBox").hidden = true;
    $("webRun").hidden = false;
    $("webDone").hidden = true;
    webLoop();
  };

  $("webPause").onclick = () => {
    if (webRun) { webRun.stop = true; setWebMsg("webRunMsg", "这一章下完就暂停…"); }
  };
  $("webResume").onclick = () => webLoop();
  $("webRunBack").onclick = () => {
    if (webRun && webRun.active) return;
    $("webRun").hidden = true;
    if (webBook) $("webInfo").hidden = false;
  };

  function drawWebRun() {
    const r = webRun, n = r.list.length;
    let ok = 0, fail = 0;
    r.list.forEach(x => { if (x.st === "ok") ok++; if (x.st === "fail") fail++; });

    $("webRunTitle").textContent = "《" + r.book.title + "》 " + r.book.source.name;
    $("webRunCount").textContent = "已下载 " + ok + " / " + n + " 章" + (fail ? " · 失败 " + fail + " 章" : "");
    $("webRunBar").style.width = Math.round(100 * (ok + fail) / n) + "%";

    // 章节列表
    const box = $("webRunList");
    box.textContent = "";
    const frag = document.createDocumentFragment();
    let focus = Math.min(r.next, n - 1);
    r.list.forEach((x, i) => {
      const line = el("div", "ch" + (x.st === "fail" ? " bad" : x.st === "wait" ? " off" : ""));
      line.textContent = ST[x.st] + " " + x.num + "  " + x.name + (x.st === "fail" ? "  （" + x.err + "）" : "");
      frag.append(line);
      if (i === focus) {
        // 自动滚动到当前章
        requestAnimationFrame(() => {
          if (line.offsetTop) box.scrollTop = Math.max(0, line.offsetTop - box.offsetTop - 60);
        });
      }
    });
    box.append(frag);

    $("webPause").hidden = !r.active;
    $("webResume").hidden = r.active || r.next >= n;
    $("webRunBack").hidden = r.active;
  }

  // 后台保活：下载时起前台服务（通知栏进度），切到别的 App 也接着下。
  // 复用导书那套原生实现（AppToolsPlugin 的 bgStart/bgUpdate/bgStop）。
  const bg = {
    on: false,
    call(m, o) { return Capacitor.nativePromise("AppTools", m, o || {}); },
    start(title) {
      if (!NATIVE) return;
      this.on = true;
      this.call("bgPermission").catch(() => { });   // 安卓13+ 弹一次通知权限，不等它
      this.call("bgStart", { title }).catch(() => { });
    },
    update(text, done, total) {
      if (!NATIVE || !this.on) return;
      this.call("bgUpdate", { text: String(text || ""), done: done | 0, total: total | 0 }).catch(() => { });
    },
    stop(text) {
      if (!NATIVE || !this.on) return;
      this.on = false;
      this.call("bgStop", { text: String(text || "") }).catch(() => { });
    }
  };

  async function webLoop() {
    const r = webRun;
    if (!r || r.active) return;
    r.active = true;
    r.stop = false;
    let streak = 0;
    setWebMsg("webRunMsg", "");
    drawWebRun();
    bg.start("《" + r.book.title + "》 " + r.book.source.name);

    try {
      while (r.next < r.list.length) {
        if (r.stop) {
          setWebMsg("webRunMsg", '已暂停。点"继续"接着下。');
          break;
        }
        const ch = r.list[r.next];
        ch.st = "busy";
        drawWebRun();
        bg.update("正在下载：" + ch.name + "（" + (r.next + 1) + " / " + r.list.length + "）", r.next, r.list.length);
        setWebMsg("webRunMsg", "正在下载：" + ch.name);

        let tries = 0;
        for (; ;) {
          try {
            const got = await downloadChapter(r.book.source, ch.url, (p, tot) => {
              setWebMsg("webRunMsg", "正在下载：" + ch.name + "（本章第 " + p + "/" + tot + " 页）");
            });
            if (!got.text) throw new Error("正文是空的");
            ch.text = got.text;
            ch.st = "ok";
            streak = 0;
            break;
          } catch (e) {
            const msg = (e && e.message) || String(e);
            if (/连不上|HTTP 5|没有返回/.test(msg) && tries < 2) {
              tries++;
              await sleep(2500 * tries);
              continue;
            }
            ch.st = "fail";
            ch.err = msg;
            streak++;
            break;
          }
        }
        r.next++;
        drawWebRun();
        if (streak >= 3) {
          setWebMsg("webRunMsg", '连着 3 章没下成，先暂停了：' + ch.err + '。可以过一会儿点"继续"。', "warn");
          break;
        }
        if (r.next < r.list.length) await sleep(600 + Math.random() * 800);
      }
    } finally {
      r.active = false;
    }

    try {
      if (r.next >= r.list.length) await webFinish();
    } finally {
      drawWebRun();
      bg.stop(($("webRunMsg").textContent || "").trim() || $("webRunCount").textContent);
    }
  }

  function composeWebText(r) {
    const b = r.book;
    const parts = [
      b.title,
      "作者：" + (b.author || "未知") + "　来源：" + b.source.name + "　" + b.url
    ];
    if (b.intro) parts.push("简介：\n" + b.intro);
    for (const c of r.list) {
      if (c.st !== "ok") {
        parts.push(c.name + "\n\n（这一章没有下载成功：" + (c.err || "未下载") + "）");
        continue;
      }
      parts.push(c.name + "\n\n" + c.text);
    }
    return parts.join("\n\n\n") + "\n";
  }

  // ───── 同一本书从不同站下：书架上只留一本，每章只留一个版本 ─────
  const wbNorm = t => cleanStr(t).replace(/[\s《》【】\[\]()（）:：,，.。!！?？·\-_—~]/g, "").toLowerCase();
  const wbHash = t => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return h.toString(36); };
  // 不同站的章节名写法不一样（「第6章 无光之海06」和「无光之海06」），去掉「第N章」后按剩下的名字对；只有章号就按章号对
  function wbChapKeys(list) {
    const seen = new Map();
    return list.map(c => {
      const s = cleanStr(c.name);
      const rest = s.replace(/^第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章节回话卷]\s*/, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
      const n = chapterNo(s);
      let k = rest ? "t:" + rest : (isNaN(n) ? "t:" + s : "n:" + n);
      const times = (seen.get(k) || 0) + 1; seen.set(k, times);
      return times > 1 ? k + "#" + times : k;        // 同名章节（好几个「番外」）按出现次序区分
    });
  }
  const wbSame = (a, b) => String(a).replace(/\s+/g, "") === String(b).replace(/\s+/g, "");

  async function wbWrite(id, key, book, map, exist) {
    const arr = Object.values(map).sort((a, b) => a.ord - b.ord);
    const srcs = [...new Set(arr.filter(c => c.text).map(c => c.src))];
    const parts = [book.title, "作者：" + (book.author || "未知") + "　来源：" + srcs.join("、") + "　" + book.url];
    if (book.intro) parts.push("简介：\n" + book.intro);
    for (const c of arr) parts.push(c.name + "\n\n" + (c.text || "（这一章没有下载成功）"));
    const name = (exist && exist.name) || book.title;                    // 你在书架上改过名就沿用
    await bookAdd(name, parts.join("\n\n\n") + "\n", id, {
      wbkey: key, platform: srcs.length > 1 ? "多来源" : (srcs[0] || book.source.name),
      url: book.url, author: (exist && exist.author) || book.author
    });
    await bookChapPut(id, map);
    return arr.filter(c => c.text).length;
  }

  // 把这次下到的章节并进书架。返回 {id, added, replaced, conflicts:[{key,name,old,neu}], commit(choices)}
  async function wbMerge(book, list, srcName) {
    const key = wbNorm(book.title), id = "wb-" + wbHash(key);
    let exist = null;
    try { exist = (await bookList()).find(b => b.id === id) || null; } catch (e) { }
    const map = (exist && await bookChapGet(id)) || {};
    const keys = wbChapKeys(list);
    let added = 0, replaced = 0; const conflicts = [];
    list.forEach((c, i) => {
      const k = keys[i], old = map[k], ok = c.st === "ok" && c.text;
      if (!old) { map[k] = { ord: c.num, name: c.name, src: srcName, text: ok ? c.text : "" }; if (ok) added++; return; }
      if (!ok) return;                                                    // 这次没下成，原来的不动
      if (!old.text || old.src === srcName || wbSame(old.text, c.text)) {  // 原来是空的 / 同一个站重下 / 内容一样：直接换
        if (!old.text) added++; else if (!wbSame(old.text, c.text)) replaced++;
        old.text = c.text; old.src = srcName; return;
      }
      conflicts.push({ key: k, name: c.name, old: { src: old.src, text: old.text, name: old.name }, neu: { src: srcName, text: c.text } });
    });
    const commit = async (choices) => {       // choices: {key: "old"|"new"}，没给的默认用新的
      let useNew = 0;
      for (const cf of conflicts) if ((choices && choices[cf.key]) !== "old") { map[cf.key].text = cf.neu.text; map[cf.key].src = cf.neu.src; useNew++; }
      const total = await wbWrite(id, key, book, map, exist);
      return { id, total, useNew };
    };
    return { id, exist: !!exist, added, replaced, conflicts, commit };
  }
  window.sfWebMerge = wbMerge;   // 留个口子方便自测

  // 冲突的章节让你一章章挑：章节名、两边来源、各一小块可以滚动的预览
  function showConflicts(conflicts, onDone) {
    const box = $("webConflict"); box.textContent = ""; box.hidden = false;
    box.style.cssText = "display:flex;flex-direction:column;gap:10px";
    box.append(el("p", "note warn", "有 " + conflicts.length + " 章书架里已经有了，是从别的站下的，内容不一样。每章只能留一个，挑一下："));
    const choice = {}; const cards = [];
    const bulk = el("div", "row fill");
    const allNew = el("button", "small", "全部用这次新下的"), allOld = el("button", "small", "全部保留原来的");
    bulk.append(allNew, allOld); box.append(bulk);
    const io = ("IntersectionObserver" in window) ? new IntersectionObserver(es => {
      for (const e of es) if (e.isIntersecting) { const f = e.target._fill; if (f) { f(); e.target._fill = null; } io.unobserve(e.target); }
    }, { rootMargin: "400px" }) : null;
    conflicts.forEach((cf, i) => {
      choice[cf.key] = "new";
      const d = el("div", "item");
      d.append(el("div", "t", cf.name));
      const mk = (which, label, side) => {
        const p = el("div", "pick"), lb = el("label"), rd = el("input");
        rd.type = "radio"; rd.name = "cf" + i; rd.checked = which === "new";
        lb.append(rd, document.createTextNode(label + " · " + side.src + " · " + side.text.length + " 字"));
        const pv = el("div", "pv"); pv.tabIndex = 0;
        p.append(lb, pv);
        rd.onchange = () => { if (rd.checked) { choice[cf.key] = which; sync(); } };
        return { p, rd, pv, text: side.text };
      };
      const o = mk("old", "原来的", cf.old), n = mk("new", "这次新下的", cf.neu);
      const sync = () => { o.rd.checked = choice[cf.key] === "old"; n.rd.checked = choice[cf.key] === "new"; o.p.classList.toggle("on", o.rd.checked); n.p.classList.toggle("on", n.rd.checked); };
      sync(); cards.push(sync);
      d.append(n.p, o.p);
      d._fill = () => { o.pv.textContent = o.text; n.pv.textContent = n.text; };      // 滚到附近才把正文填进去，章节多也不卡
      if (io) io.observe(d); else d._fill();
      box.append(d);
    });
    allNew.onclick = () => { for (const k in choice) choice[k] = "new"; cards.forEach(f => f()); };
    allOld.onclick = () => { for (const k in choice) choice[k] = "old"; cards.forEach(f => f()); };
    const ok = el("button", "primary", "按上面选的存进书架");
    ok.onclick = async () => { ok.disabled = true; ok.textContent = "保存中…"; if (io) io.disconnect(); await onDone(choice); box.hidden = true; box.textContent = ""; };
    box.append(ok);
    box.scrollIntoView({ block: "start" });
  }

  window.sfShowConflicts = showConflicts;

  async function webFinish() {
    const r = webRun;
    const okList = r.list.filter(c => c.st === "ok");
    $("webConflict").hidden = true;
    if (!okList.length) {
      setWebMsg("webRunMsg", "一章都没下成，没有存进书架。", "warn");
      return;
    }
    const fail = r.list.filter(c => c.st === "fail").length;
    const done = async (m, choices) => {
      const res = await m.commit(choices);
      r.savedId = res.id;
      const bits = [];
      if (m.exist) {
        if (m.added) bits.push("新增 " + m.added + " 章");
        if (m.replaced) bits.push("更新 " + m.replaced + " 章");
        if (m.conflicts.length) bits.push("重复的 " + m.conflicts.length + " 章里 " + res.useNew + " 章换成了新下的");
      }
      setWebMsg("webRunMsg",
        (m.exist ? "已并进书架上的《" + r.book.title + "》，现在共 " + res.total + " 章" + (bits.length ? "（" + bits.join("，") + "）" : "")
          : "下载完成，已存进书架：《" + r.book.title + "》（" + okList.length + " 章）")
        + (fail ? "，这次有 " + fail + " 章没下成" : ""), "ok");
      $("webDone").hidden = false;
      try { await loadBooks(); } catch (e) { }
    };
    try {
      const m = await wbMerge(r.book, r.list, r.book.source.name);
      if (m.conflicts.length) {
        setWebMsg("webRunMsg", "下载完成。有 " + m.conflicts.length + " 章和书架上已有的重复了，在下面挑好再存。", "warn");
        showConflicts(m.conflicts, async choices => {
          try { await done(m, choices); } catch (e) { setWebMsg("webRunMsg", "存书架失败：" + ((e && e.message) || e), "warn"); }
        });
      } else {
        await done(m, null);
      }
    } catch (e) {
      setWebMsg("webRunMsg", "存书架失败：" + ((e && e.message) || e), "warn");
    }
  }

  /* 保存 / 做卡 / 去书架 */
  $("webSaveTxt").onclick = async () => {
    if (!webRun || !webRun.savedId) return;
    try {
      const text = await bookText(webRun.savedId);
      setWebMsg("webRunMsg", await fileOut("save", safe(webRun.book.title) + ".txt", text), "ok");
    } catch (e) { setWebMsg("webRunMsg", "没存成：" + ((e && e.message) || e), "warn"); }
  };
  $("webMakeCard").onclick = () => {
    if (!webRun || !webRun.savedId) return;
    show("card");
    $("cardBook").value = webRun.savedId;
    if ($("cardBook").onchange) $("cardBook").onchange();
  };
  $("webToShelf").onclick = () => show("shelf");

  /* ============================================================
     源站管理 UI（密钥 tab）
     ============================================================ */

  let editingSrc = null;   // 正在编辑的源站 id; 新增时是 ""

  function renderSources() {
    const box = $("srcList");
    box.textContent = "";
    if (!sources.length) box.append(el("p", "hint", '还没有源站。点下面"新增源站"添加。'));
    for (const s of sources) {
      const d = el("div", "item");
      const t = el("div", "t");
      t.append(document.createTextNode(s.name));
      if (!s.enabled) {
        const tag = el("span", "tag", "已禁用");
        tag.style.marginLeft = "8px";
        t.append(tag);
      }
      d.append(t);
      d.append(el("div", "s", s.base + s.searchPath));

      const row = el("div", "row");
      const toggle = el("button", "small", s.enabled ? "禁用" : "启用");
      toggle.onclick = () => { s.enabled = !s.enabled; saveSources(); renderSources(); };
      const edit = el("button", "small", "编辑");
      edit.onclick = () => openSrcForm(s);
      const del = el("button", "small", "删除");
      del.onclick = () => {
        if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "确认删除"; return; }
        sources = sources.filter(x => x.id !== s.id);
        saveSources();
        if (editingSrc === s.id) closeSrcForm();
        renderSources();
      };
      row.append(toggle, edit, del);
      d.append(row);
      box.append(d);
    }
  }

  function openSrcForm(s) {
    editingSrc = s ? s.id : "";
    $("srcFormTitle").textContent = s ? "编辑源站" : "新增源站";
    $("s_name").value = s ? s.name : "";
    $("s_base").value = s ? s.base : "";
    $("s_search").value = s ? s.searchPath : "/s?q={kw}";
    $("srcTestMsg").textContent = "";
    $("srcForm").hidden = false;
    $("srcAdd").hidden = true;
    $("srcForm").scrollIntoView({ block: "start" });
  }

  function closeSrcForm() {
    editingSrc = null;
    $("srcForm").hidden = true;
    $("srcAdd").hidden = false;
  }

  $("srcAdd").onclick = () => openSrcForm(null);
  $("srcCancel").onclick = closeSrcForm;

  $("srcSave").onclick = () => {
    const name = $("s_name").value.trim();
    const base = $("s_base").value.trim().replace(/\/+$/, "");
    const searchPath = $("s_search").value.trim();
    if (!name || !base || !searchPath) {
      $("srcTestMsg").textContent = "站点名、地址、搜索路径都要填。";
      return;
    }
    if (!searchPath.includes("{kw}")) {
      $("srcTestMsg").textContent = "搜索路径里要包含 {kw}（关键词占位）。";
      return;
    }
    const cur = sources.find(x => x.id === editingSrc);
    if (cur) {
      cur.name = name;
      cur.base = base;
      cur.searchPath = searchPath;
    } else {
      sources.push({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name, base, searchPath, type: "biquge", enabled: true
      });
    }
    saveSources();
    closeSrcForm();
    renderSources();
  };

  $("srcTest").onclick = async () => {
    const base = $("s_base").value.trim().replace(/\/+$/, "");
    const searchPath = $("s_search").value.trim();
    if (!base || !searchPath) { $("srcTestMsg").textContent = "先填地址和搜索路径。"; return; }
    $("srcTestMsg").textContent = "测试中…";
    try {
      const src = { base, searchPath, type: "biquge", name: "测试" };
      const results = await searchOne(src, "斗破苍穹");
      $("srcTestMsg").textContent = results.length
        ? "连接成功！搜到 " + results.length + " 个结果，第一个是《" + results[0].title + "》。"
        : "连上了，但搜索没有返回结果（可能是搜索路径不对）。";
    } catch (e) {
      $("srcTestMsg").textContent = "测试失败：" + ((e && e.message) || e);
    }
  };

  $("srcReset").onclick = () => {
    if ($("srcReset").dataset.sure !== "1") {
      $("srcReset").dataset.sure = "1";
      $("srcReset").textContent = "确认恢复？";
      return;
    }
    $("srcReset").dataset.sure = "";
    $("srcReset").textContent = "恢复默认";
    sources = DEFAULT_SOURCES.map(s => Object.assign({}, s));
    saveSources();
    closeSrcForm();
    renderSources();
  };

  renderSources();

  /* ---------- 调试：抓网页源码存到下载（给开发者对着真实 HTML 调解析） ---------- */
  // 用 App 自己的 WebView 抓 url 源码存到 下载/书房，返回提示文字
  async function grabSource(url) {
    if (!NATIVE) return "只能在 App 里用";
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    try {
      let html = "";
      try { const r = await fetchRendered(url, DESKTOP_UA, 25000); html = r.html; }
      catch (e) { const r = await fetchPage(url, 15000, DESKTOP_UA); html = r.html; }
      let host = "site"; try { host = new URL(url).hostname.replace(/^www\./, ""); } catch (e) { }
      const name = "调试_" + host + "_" + Date.now() + ".html";
      const res = await Capacitor.nativePromise("AppTools", "save", { name, mime: "text/html", text: html });
      return "已存：" + name + "（" + html.length + " 字），告诉我就行";
    } catch (e) { return "失败：" + (((e && e.message) || e) + "").slice(0, 30); }
  }

  if ($("dbgGrab")) $("dbgGrab").onclick = async () => {
    const url = ($("dbgUrl").value || "").trim();
    if (!url) { $("dbgMsg").textContent = "先粘网址"; return; }
    $("dbgMsg").textContent = "抓取中…（用浏览器内核，可能十几秒）";
    $("dbgMsg").textContent = await grabSource(url);
  };

})();
