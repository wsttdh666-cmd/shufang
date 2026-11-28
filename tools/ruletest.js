const fs=require("fs");const {JSDOM}=require(process.env.HOME+"/node_modules/jsdom");
const buf=fs.readFileSync(process.argv[2]);let html=buf.toString("utf8");if(/charset=["']?gb/i.test(html))html=new TextDecoder("gbk").decode(buf);
const pageUrl=process.argv[3];const doc=new JSDOM(html).window.document;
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
      ];
      for (const p of adPatterns) text = text.replace(p, "");
      text = text.replace(/\n{3,}/g, "\n\n").trim();

      return { text };
    }
  };


const b=RULE_BIQUGE.book(doc,pageUrl);
console.log("title:",b.title,"| author:",b.author,"| chapters:",b.chapters.length);
b.chapters.slice(0,6).forEach(c=>console.log("  ",c.num,c.name,c.url));console.log("  ...");
b.chapters.slice(-3).forEach(c=>console.log("  ",c.num,c.name,c.url));
if(process.argv[4]){const cb=fs.readFileSync(process.argv[4]);let ch=cb.toString("utf8");if(/charset=["']?gb/i.test(ch))ch=new TextDecoder("gbk").decode(cb);
const r=RULE_BIQUGE.chapter(new JSDOM(ch).window.document);const txt=typeof r==="string"?r:(r.text||r.content||JSON.stringify(r));console.log("chapter len:",txt.length);console.log(txt.slice(0,160));console.log("...",txt.slice(-120));}
