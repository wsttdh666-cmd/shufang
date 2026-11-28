const fs=require("fs");const {JSDOM}=require(process.env.HOME+"/node_modules/jsdom");
const {execSync}=require("child_process");
const UA="Mozilla/5.0 (Linux; Android 14; 23127PN0CC Build/UKQ1.230804.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36";
let nfetch=0;
function fetchRaw(u){nfetch++;const f=process.env.HOME+"/ct_tmp.html";execSync(`curl -s -L -m 12 --interface wlan0 -A '${UA}' -o ${f} '${u}'`);const buf=fs.readFileSync(f);let h=buf.toString("utf8");if(/charset=["']?gb/i.test(h))h=new TextDecoder("gbk").decode(buf);return h;}
const get=async u=>({doc:new JSDOM(fetchRaw(u)).window.document});
const pageUrl=process.argv[2];const doc=new JSDOM(fetchRaw(pageUrl)).window.document;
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

(async()=>{
const b=RULE_BIQUGE.book(doc,pageUrl);
const ch=await loadCatalog(get,doc,pageUrl);
console.log("title:",b.title,"| old:",b.chapters.length,"| NEW:",ch.length,"| fetches:",nfetch);
ch.slice(0,4).forEach(c=>console.log("  ",c.num,c.name,c.url));console.log("  ...");
ch.slice(-4).forEach(c=>console.log("  ",c.num,c.name,c.url));
if(ch.length&&process.argv[3]){const c=ch[Math.min(ch.length-1,+process.argv[3])];const r=RULE_BIQUGE.chapter(new JSDOM(fetchRaw(c.url)).window.document);console.log("CHAPTER",c.name,"len:",r.text.length);console.log(r.text.slice(0,150).replace(/\n/g," / "));console.log("...",r.text.slice(-100).replace(/\n/g," / "));}
})();
