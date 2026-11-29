/* 制卡：问卷（卡的类型、你演谁、AI 帮你想一批开场白）、接口/手动两种做法、卡库、文风库。
   每个开场白是一条世界线，导出时把它专属的世界书条目绑在它身上。
   用到 index.html 里的全局：$, el, db, txRW, reqP, parseJson, fileOut, safe, embedCard, coverPng, placeholderPng,
   bookText, BOOKS, S, prof, ERR, apiText */
(() => {
  "use strict";

  /* ───────── 存储：卡和文风都放在 text 库里，用前缀区分 ───────── */
  const K_CARD = "card::", K_IMG = "cardimg::", K_STYLE = "style::", K_MAT = "cardmat::";
  const kvPut = (key, val) => txRW(t => { t.objectStore("text").put(val, key); });
  const kvDel = key => txRW(t => { t.objectStore("text").delete(key); });
  const kvGet = async key => reqP((await db()).transaction("text").objectStore("text").get(key));
  async function kvList(prefix) {
    const st = (await db()).transaction("text").objectStore("text");
    const vals = await reqP(st.getAll(IDBKeyRange.bound(prefix, prefix + "￿")));
    return vals.map(v => { try { return JSON.parse(v); } catch (e) { return null; } }).filter(Boolean);
  }
  const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const cardPut = c => kvPut(K_CARD + c.id, JSON.stringify(c));
  const cardGet = async id => { const v = await kvGet(K_CARD + id); return v ? JSON.parse(v) : null; };
  const cardList = async () => (await kvList(K_CARD)).sort((a, b) => b.created - a.created);
  const stylePut = s => kvPut(K_STYLE + s.id, JSON.stringify(s));
  const styleList = async () => (await kvList(K_STYLE)).sort((a, b) => b.created - a.created);
  // 同一本书再提炼一次：更新原来那条，不在文风库里堆同名的
  async function styleUpsert(name, book, text) {
    book = srcName(book); name = sName(name) || book || "未命名";
    const all = await styleList(), old = all.find(x => sName(x.name) === name && srcName(x.book) === book);        // 同名同书才更新，别的一律新建，不盖掉手改过的
    await stylePut(old ? Object.assign(old, { name, text, created: Date.now() }) : { id: newId("s"), created: Date.now(), name, book, text });
  }

  // 模型有时把一段话回成对象或数组（比如把「两部分」拆成两个键），摊平成文字，别存成 [object Object]
  const flat = v => v == null ? "" : typeof v === "string" ? v : Array.isArray(v) ? v.map(flat).filter(Boolean).join("\n") : typeof v === "object" ? Object.keys(v).map(k => { const t = flat(v[k]); return t ? (/^\d+$/.test(k) ? t : k + "：" + t) : ""; }).filter(Boolean).join("\n") : String(v);
  const str = v => flat(v).trim();
  const arr = v => Array.isArray(v) ? v : [];
  const listOf = x => Array.isArray(x) ? x : (x && typeof x === "object") ? Object.values(x) : [];
  const errText = e => (e && (ERR[e.code] || e.message)) || (e && e.code === "invalid_json" ? "模型回的格式不对，再试一次。" : e && e.code === "empty_completion" ? "模型没回内容，再试一次。" : String(e));
  const cleanLabel = v => str(v).replace(/[〔〕「」『』《》"“”\n\r<>$`{}]/g, "").replace(/--+/g, "—").replace(/\s+/g, " ").trim().slice(0, 16);
  const labelKey = v => cleanLabel(v).replace(/\s/g, "");
  const uniq = (label, names) => { let l = label || "开场"; while (names.has(l)) l += "·2"; names.add(l); return l; };
  const normKind = k => { k = str(k).toLowerCase(); return /if/.test(k) ? "if" : /au|平行|异世界/.test(k) ? "au" : "canon"; };
  const revNow = () => Math.floor(Date.now() / 1000).toString(36).slice(-4);
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { }
    try {
      const ta = document.createElement("textarea"); ta.value = text; ta.style.cssText = "position:fixed;left:-9999px;top:0";
      document.body.append(ta); ta.select(); const ok = document.execCommand("copy"); ta.remove(); return ok;
    } catch (e) { return false; }
  }

  /* ───────── 问卷 ───────── */
  const KIND = { canon: "原著里的某个时间点", "if": "IF 线：从某一点岔开", au: "平行世界：人不变，换个世界" };
  const KIND_SHORT = { canon: "原著", "if": "IF 线", au: "平行世界", blank: "空白", "": "自写" };
  const KIND_HINT = {
    canon: "哪个时间点？比如：故事开头／第 30 章两人刚重逢／大结局之后一年。",
    "if": "如果什么？比如：如果那天她没有上那趟车。",
    au: "换成什么世界？比如：现代大学，没有超能力，其余关系不变。"
  };
  const LEN = { short: "400 到 600 字", std: "800 到 1200 字", long: "1500 到 2500 字" };
  const BATCH_N = { short: 5, std: 3, long: 2 };          // 手动模式一次让 AI 写几个，太多它会写不完
  let form = { mode: "api", type: "single", role: "oc", who: "", style: "", aiN: 10, aiHow: "write", focus: "", len: "std", styleSize: "short", blank: true, index: true, lines: [] };
  try {
    const f = JSON.parse(localStorage.getItem("sf:cs:form") || "null");
    if (f && typeof f === "object") { if (f.aiN == null) f.lines = []; form = Object.assign(form, f); if (!Array.isArray(form.lines)) form.lines = []; }   // 老版本默认带的那一条不要了
  } catch (e) { }
  const saveForm = () => { try { localStorage.setItem("sf:cs:form", JSON.stringify(form)); } catch (e) { } };
  const info = () => { if (typeof cardInfo === "function") cardInfo(); };

  function drawLines() {
    const box = $("csLines"); box.textContent = "";
    form.lines.forEach((ln, i) => {
      const d = el("div", "csline");
      const r1 = el("div", "row fill");
      const name = el("input"); name.type = "text"; name.value = ln.label; name.maxLength = 16; name.placeholder = "名字，比如：初遇"; name.style.flex = "1";
      name.setAttribute("aria-label", "我指定的第 " + (i + 1) + " 个开场的名字");
      name.oninput = () => { ln.label = name.value; saveForm(); };
      const del = el("button", "small", "删掉"); del.style.flex = "0 0 auto";
      del.onclick = () => { form.lines.splice(i, 1); saveForm(); drawLines(); drawForm(); info(); };
      r1.append(name, del);
      const kind = el("select"); kind.setAttribute("aria-label", "这条世界线的类型");
      for (const k of Object.keys(KIND)) { const o = el("option", null, KIND[k]); o.value = k; kind.append(o); }
      kind.value = ln.kind;
      const note = el("textarea"); note.rows = 2; note.value = ln.note; note.placeholder = KIND_HINT[ln.kind]; note.setAttribute("aria-label", "说明");
      note.oninput = () => { ln.note = note.value; saveForm(); };
      kind.onchange = () => { ln.kind = kind.value; note.placeholder = KIND_HINT[ln.kind]; saveForm(); };
      d.append(r1, kind, note); box.append(d);
    });
  }
  async function drawStyleSelect() {
    const list = await styleList();                    // 先读完再动界面，两次调用撞在一起也不会画出重复的
    const sel = $("csStyle"), cur = form.style; sel.textContent = "";
    const add = (v, t) => { const o = el("option", null, t); o.value = v; sel.append(o); };
    add("", "不带文风");
    add("auto", "提炼这本书的文风");
    for (const s of list) add(s.id, "文风库：" + (sName(s.name) || "未命名"));
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : "";
    form.style = sel.value;
  }
  function drawForm() {
    for (const b of $("csMode").children) b.setAttribute("aria-checked", String(b.dataset.v === form.mode));
    $("csType").value = form.type; $("csRole").value = form.role; $("csWho").value = form.who;
    $("csAiN").value = form.aiN; $("csAiHow").value = form.aiHow; $("csFocus").value = form.focus; $("csLen").value = form.len; $("csStyleSize").value = STYLE_SIZE[form.styleSize] ? form.styleSize : "short";
    $("csBlank").checked = !!form.blank; $("csIndex").checked = !!form.index;
    $("csWhoBox").hidden = form.role !== "replace";
    $("csApiBox").hidden = form.mode !== "api"; $("csApiBox").style.display = form.mode === "api" ? "flex" : "none";
    $("csManualBox").hidden = form.mode !== "manual"; $("csManualBox").style.display = form.mode === "manual" ? "flex" : "none";
    const cc = $("cardChar"); if (cc && cc.parentElement) cc.parentElement.hidden = form.type !== "single";
    const warn = checkForm(readForm()); $("csWarn").hidden = !warn; $("csWarn").textContent = warn || "";
    const b = BOOKS.find(x => x.id === $("cardBook").value);
    $("csCopyFull").hidden = !(b && b.chars <= 60000);
    // 文风库“新建”里的选书和篇幅
    const sb = $("csStyleBook"), cur = sb.value || $("cardBook").value; sb.textContent = "";
    if (!BOOKS.length) add2(sb, "", "书架是空的");
    for (const x of BOOKS) add2(sb, x.id, x.name);
    if (BOOKS.some(x => x.id === cur)) sb.value = cur;
    $("csStyleSize2").value = $("csStyleSize").value;
  }
  function readForm() {
    const names = new Set(["空白开场"]);
    const lines = form.lines.map((l, i) => ({ label: uniq(cleanLabel(l.label) || ("我的开场" + (i + 1)), names), kind: KIND[l.kind] ? l.kind : "canon", note: str(l.note), teaser: "" }));
    return {
      mode: form.mode, type: form.type, role: form.role, who: str(form.who), style: form.style, lines, char: str(($("cardChar") || {}).value),
      aiN: Math.max(0, Math.min(20, Math.round(+form.aiN) || 0)), aiHow: form.aiHow === "pick" ? "pick" : "write", focus: str(form.focus),
      len: LEN[form.len] ? form.len : "std", styleSize: STYLE_SIZE[form.styleSize] ? form.styleSize : "short", blank: !!form.blank, index: !!form.index
    };
  }
  function checkForm(o) {
    if (o.role === "replace" && !o.who) return "写上顶替谁。";
    if (o.type === "single" && o.role === "replace" && !o.char) return "单人卡要顶替书里的人时，先写清 AI 演谁；想让 AI 演所有人就选世界卡。";
    if (o.type === "single" && o.role === "replace" && o.char === o.who) return "AI 演的和你顶替的是同一个人。换一个，或改成世界卡。";
    if (!o.aiN && !o.lines.length && !o.blank) return "至少要有一个开场白。";
    return "";
  }
  // 接口模式写完基础设定之后还要调几次模型：想点子 1 + 每个要写的开场白 1
  const calls = o => (o.aiN ? 1 : 0) + o.lines.length + (o.aiHow === "write" ? o.aiN : 0);

  /* ───────── 提示词 ───────── */
  const HUMAN = `写法要求（这一段最重要）。写出来要像一个有手感的真人作者，读的人不该觉得是机器写的：
1. 每一句都要给出新东西：新的动作、新的信息、情绪的变化。一个意思说过了就不换个说法再说，也不在段尾总结或升华。
2. 不用「不是A，而是B」「不是……是……」这类句式制造转折，直接写它是什么。
3. 不把动作拆成流水账（走过去、站定、停了几秒、伸出手）。一个动作一句话带过，笔墨留给只有这个场面才有的细节。
4. 句子有长有短。该连着说的用逗号和连词连起来，不要满篇短句加句号，也不要一句话占一段。
5. 比喻少而准，没有画面就不用，要用就从这个故事自己的世界里取材（这家人的灶台、这座城的天气、这个行当的家什）。不用水面、湖、镜子、冰、深渊、潮水、羽毛、刀这类到处都能套的喻体；同一个比喻全文只出现一次。
6. 对话像人说话：一句里把话说完，可以有口头禅、废话、打岔、答非所问和没说出口的意思。不写一问一答、每句只有两三个字的接龙。
7. 情绪落在行为、细节和选择上，不贴「复杂的情绪」「难以言说」「莫名」这类标签，也不替读者解释每个情绪的来由。人可以直白，可以失态，可以绕回同一句话，这比克制的漂亮话更像真人。
8. 下面这些不要出现：声音很稳、手很稳、眼神很稳、仿佛、似乎在诉说、一丝、某种、不易察觉、空气凝固、时间静止、嘴角勾起、眸子、心湖、指节泛白；用破折号强调；用省略号卖关子。
9. 细节要具体到这个人、这个地方才有：他的口头禅、屋里一件旧东西、当地的吃食、他改不掉的小毛病。放在谁身上都成立的描写删掉。
10. 前后一致：谁手里拿着什么、人在哪儿、是白天还是夜里，写了就别忘；数字要数对。
11. 人设用平实的陈述句写事实和具体习惯，不堆形容词，不写「外表……内心……」「既……又……」这种套路对照。`;

  // 文风预设分三档篇幅：短的省 token，长的把手法和禁令写细。只约束写法，不给内容设限
  const STYLE_SIZE = { short: "800 到 1000 字，放进提示词里大约 1000 到 1500 token", mid: "2000 到 2400 字，大约 3000 token", long: "4000 到 4500 字，大约 6000 token" };
  function styleSpec(size) {
    const z = STYLE_SIZE[size] ? size : "short", S = z === "short", L = z === "long";
    const sec = [];
    sec.push(`<usage>\n${S ? "一两行" : "两到四行"}：这份预设只管叙述（感知、意象、节奏、语气）；术语和示例是工作用语，不进正文、不许搬用；和硬性规则冲突时听硬性规则。\n</usage>`);
    if (!S) sec.push(`<register_baseline>\n${L ? "这本书的语言底子是哪一种（现代白话、半文半白、古风、翻译腔、口语网络腔之类），什么场合允许换档。列出和这个底子冲突、一出现就走样的词类和句式，点到具体的词。" : "两三行：语言底子是哪一种，什么场合允许换档，哪几类词和句式一出现就走样（点到具体的词）。"}\n</register_baseline>`);
    sec.push(`<voice>\n${S ? "一段，一百五十字以内。这支笔的语言底子和口吻；离人物多近；看人看事往哪边偏；好笑时怎么笑，难过时怎么收。" : L ? "三到六段，写「这支笔」是个什么样的人：读过什么、见过什么，站在离人物多远的地方，看人看事往哪边偏，好笑时怎么笑，难过时怎么收，对死亡、爱和欲望这类大东西下手多重。写成对一个人的描述，不写成条目。最后一段说清它什么时候什么手法都不用，只把事情老老实实讲完。" : "两三段，写「这支笔」是个什么样的人：站在离人物多远的地方，看人看事往哪边偏，好笑时怎么笑，难过时怎么收，什么时候什么手法都不用。"}\n</voice>`);
    sec.push(`<craft>\n${S ? "每组一到三句，写「它怎么做」：" : L ? "每组起一个短名，写清「它怎么做」和「它不是什么」（和容易混淆的写法划开界限），手法容易被用滥的给个上限。造象的每一种各配一个你新写的短例：" : "每组两到四句，写「它怎么做」，容易被用滥的给个上限："}
【造象】这本书的比喻和观察往哪几处取材${S ? "" : "，三到七种"}；
【偏移】它的笑点、反讽或伤感从哪几种错位里来；
${S ? "" : "【用词】口语还是书面，爱用和不用的词类，时代与地域的规矩；\n"}【句法】默认的呼吸（长句还是短句，重音落在哪），段落有哪几种收法；
【视距】镜头离人多远，哪些细节写，哪些不写；
【对话】提示语和对话前后的叙述怎么配（台词说什么归人物管）；
【亲密】用同一双眼睛写亲密戏和感情戏时看什么、句子怎么走。只描述写法，不设禁区，写到哪一步归剧情和别的规则管。
</craft>`);
    sec.push(`<tuning_forks>\n第一行：动笔前默读，只学方法和力度，不搬词句和物象。\n然后${S ? "三" : L ? "五到九" : "四到五"}条。每条先用【手法 + 手法】标出示范的是 craft 里的哪几样，再给一两句你自己新写的示范句；不引用、不改写原书的句子，不出现书里的人名地名，各条的场景、人物、物件互不相同。\n</tuning_forks>`);
    sec.push(`<forbidden>\n${S ? "六到八" : L ? "十到十六" : "八到十"}条，编号，${S ? "每条一行，" : ""}点到具体的词或句式。只收两类写法上的毛病：这本书里见不到的写法；模型模仿它时最容易滑进去的毛病（替读者解释的收尾、空泛的情绪词、套路比喻、连着几个没分量的小动作，等等）。${S ? "" : "容易误伤的，补一句什么情况不算。"}\n</forbidden>`);
    if (!S) sec.push(`<binding_sentence>\n${L ? "两小段。第一段用一样吃的、喝的或摸得着的东西说出这种文风的口感；第二段写一个场面：读它的时候，像是谁坐在对面，怎样讲一件事。" : "一小段：用一样吃的、喝的或摸得着的东西说出这种文风的口感。"}\n</binding_sentence>`);
    if (L) sec.push(`<language_arbitration>\n四行收束：这份文风控制什么；不控制什么；和别的规则冲突时谁优先；没有例外。\n</language_arbitration>`);
    return `为这本书写一份「文风预设」，给另一个写手（模型）照着写。
篇幅：连标签在内 ${STYLE_SIZE[z]}，不要超。每一句都要具体到换一本书就不成立，放在哪本书上都对的话一句不留；不写剧情，不出现书里的人名和地名。
它只描述和约束「怎么写」。不要给题材、尺度、亲密程度、人物能做什么和说什么设限；拿不准算不算在限制内容的，就不写。
直接按下面的结构输出，标签原样保留，不要用 JSON，前后不要加解释：

<writing_style>

[给这种文风起个名字：两到四个字，用一个能让人尝到质感的物件或意象，不用书名和人名]

${sec.join("\n\n")}

</writing_style>`;
  }

  // 从模型的回复里取出文风：认 <writing_style> 整块，也认老式的 JSON；顺手取出它起的名字
  function pickStyle(raw) {
    let t = String(raw || "").replace(/<think>[\s\S]*?<\/think>/g, "");
    if (/"(writing_style|style)"\s*:/.test(t)) { try { const v = parseLoose(t); if (v && (v.writing_style || v.style)) t = str(v.writing_style || v.style); } catch (e) { } }   // 模型没听话、包进了 JSON：先解开，不然存下的是满篇转义符
    // 模型常在正文前先提一句「按 <writing_style> 结构输出」：开头标签取正文（<usage>）前最近的那个，结尾取它之后的第一个
    const opens = [...t.matchAll(/<writing_style[^>]*>/g)];
    if (opens.length) {
      const u = t.search(/<(usage|register_baseline|voice)>/);
      const o = (u >= 0 ? opens.filter(x => x.index < u).pop() : null) || opens[0];
      const from = o.index + o[0].length, end = t.indexOf("</writing_style>", from);
      t = end >= 0 ? t.slice(from, end) : t.slice(from);      // 没写完、少了结尾标签：开头标签之后的都收下
    }
    t = t.replace(/^\s*```\w*\s*|\s*```\s*$/g, "").trim();
    let name = "";
    const n = t.match(/^\s*[\[【]([^\]】\n]{1,24})[\]】]\s*\n(?=\s*<)/);      // 名字行后面得紧跟着标签，免得把老式文风的第一个小标题当成名字
    if (n) { name = n[1].trim(); t = t.slice(n[0].length).trim(); }
    return { name, text: t };
  }
  // 文风的名字只留名字本身（跳跳糖），哪本书来的另存在 book 里，列表上单独一行显示
  const srcName = b => String(b || "").trim().replace(/^《([^《》]*)》$/, "$1").replace(/\s*[（(]\s*\d+\s*章\s*[）)]\s*$/, "").trim();
  const sName = n => { const t = String(n || "").replace(/\s*[（(]\s*(来自)?《[^》]*》\s*[）)]\s*$/, "").trim(), m = t.match(/^《([^《》]*)》$/); return m ? srcName(m[1]) : t; };
  const styleName = (picked, book) => sName(picked) || srcName(book) || "未命名";

  const whoIsChar = o => o.type === "single"
    ? `这是一张单人卡。AI 扮演的角色（{{char}}）是「${o.char || "出场最多的主要人物"}」。`
    : `这是一张世界卡，不扮演单个角色。{{char}} 是旁白，同时替书里除 {{user}} 以外的每个人说话和行动。`;
  const whoIsUser = o => o.role === "replace"
    ? `{{user}} 顶替书里的「${o.who}」。「${o.who}」由玩的人来演，AI 不替「${o.who}」说话、行动或写内心；其他人物按原著里对待「${o.who}」的方式对待 {{user}}。`
    : `{{user}} 是进入这个世界的原创人物，身份由玩的人自己定，卡里不替 {{user}} 设定身份、长相和过去。`;
  const lineDesc = ln => ln.kind === "if"
    ? `IF 线：${ln.note || "挑原著里一个关键的选择，写它走向另一边"}。从这一点开始和原著分岔：分岔点之前的事照原著，之后的原著剧情不再是既定事实。`
    : ln.kind === "au"
      ? `平行世界：${ln.note || "换成现代都市"}。人物的性格、说话方式和彼此之间的牵绊保留，世界背景按这里换掉；原著世界观里和它冲突的部分以这里为准。`
      : `原著里的时间点：${ln.note || "故事开头"}。开场白发生在这个时刻。在这之前原著里发生过的事都算数；在这之后的事还没发生，人物不知道，也不要提前写出来。`;

  const descSpec = o => o.type === "single"
    ? `description 只写这个人不随剧情变化的东西：身份来历、长相和穿着习惯、说话方式（给两三句一听就是他的口头语或句式，自己拟，不抄原文）、行事习惯、在意什么、怕什么；对陌生人、对熟人、对亲近的人分别是什么态度（写他怎么做、怎么说，不列形容词），别人第一眼看到的样子和熟了才看得到的样子差在哪。随剧情阶段变化的处境不要写在这里，会按开场白另外写。600 字以内。`
    : `description 写两部分：① 旁白规则：第三人称叙述；不替 {{user}} 做决定、说话或写内心；每次回复停在需要 {{user}} 反应的地方；人物各有各的说话方式，不要都一个腔调。② 主要人物速写：每人两三句，写出能把他们区分开的脾气和说话方式${o.role === "replace" ? `（不包括「${o.who}」）` : ""}。700 字以内。`;
  const PERSONA_TPL = `Basic_Info:
  name: ""
  nicknames:
    - ""
  gender: ""
  species: ""
  birthplace: ""
  origin: ""            # 出身和家里的底色，一两句，不写具体哪件事

Appearance:
  hair: ""
  eyes: ""
  face: ""
  body: ""
  aura: ""              # 往那儿一站给人什么感觉
  unique_features:
    - ""

Sensory:
  voice: ""             # 嗓音，认真起来、心虚的时候怎么变
  scent: ""

Attire:
  style: ""
  casual: ""
  formal_or_combat: ""
  accessories:
    - ""
  carry_on_items:
    - ""

Personality:
  core:                 # 性格底色，三到六条。每条写成「特质：它具体怎么表现」，两三句，要有行为
    - ""
  toward_close_ones:    # 对亲近的人是什么样
    - ""
  flaws:
    - ""

Speech:
  tone: ""              # 语气、语速、句子长短，对不同的人有什么差别
  habits:               # 口癖、常用句式、爱用的说法
    - ""
  sample_lines:         # 你自己拟的两三句，一听就是这个人；不抄原文
    - ""

Reactions:              # 各种情绪下的小反应：表情、动作、声音，各一两句
  happy: ""
  scheming: ""
  embarrassed: ""
  angry: ""
  sad_or_blank: ""
  scared_or_hurt: ""

Behavior:               # 遇到事情会怎么做
  in_trouble: ""
  when_questioned: ""
  when_lying: ""
  when_cared_for: ""
  when_someone_needs_help: ""

Likes:
  - ""
Dislikes:
  - ""
Fears:
  - ""
Drive: ""               # 一直想要的东西，或者一直在躲的东西

Abilities:              # 只写天生的、或这个人的核心本事怎么用；某个阶段才学会的写进经历
  - ""`;
  function toYaml(v, n) {
    const pad = "  ".repeat(n || 0), q = x => '"' + String(x == null ? "" : x).replace(/"/g, "'").replace(/\s*\n\s*/g, " ") + '"';
    if (Array.isArray(v)) return v.map(x => (x && typeof x === "object") ? pad + "-\n" + toYaml(x, (n || 0) + 1) : pad + "- " + q(x)).join("\n");
    return Object.keys(v).map(k => (v[k] && typeof v[k] === "object") ? pad + k + ":\n" + toYaml(v[k], (n || 0) + 1) : pad + k + ": " + q(v[k])).join("\n");
  }
  const personaText = v => (v && typeof v === "object") ? toYaml(v, 0) : str(v);
  const personaSpec = o => o.role === "replace"
    ? `user_persona：把「${o.who}」写成给玩的人用的 User 人设。写的是这个人本身：性格底色、长相、说话的口吻、遇到事会怎么做、各种情绪下的小反应。照下面的 YAML 模板填，键名和缩进保留，井号后面的说明不用抄，整段作为一个字符串放进 user_persona。
   · 不写剧情：不出现具体事件，不写「后来」「某岁时」「通关后」，不写某个阶段才有的身份、头衔、物品，也不写和谁的关系走到了哪一步。这张卡会从不同的时间点、IF 线和平行世界开场，人设要放在哪条线上都成立。
   · 性格和反应要写出行为，不堆形容词：什么场合、怎么做、怎么说。
   · 只写书里看得出来的；书里没提的项空着（""），不要猜。
   · 篇幅 1500 到 2200 字，尽量不超过 3000 token，宁可少写也不凑。
${PERSONA_TPL}
user_history：把「${o.who}」在原著里的经历按先后分成四到八个阶段，写成数组，每项两样：stage（阶段名，带上年龄或时间点，14 字以内）和 content（这一阶段发生在这个人身上的事、学会的本事、得到的东西和身份、和谁的关系有了什么变化；只写事件和它带来的后果，直白陈述，不加形容和评价，150 字以内）。凡是会随时间线变的东西都放在这里，它们会做成世界书条目，跟着开场白所在的时间点开关。`
    : `user_persona：留空字符串。`;
  const historyFmt = o => o.role === "replace" ? ',"user_history":[{"stage":"阶段名","content":"……"}]' : "";
  // 写开场白时让模型标出：这条线上，原著经历已经走到了第几个阶段
  const untilSpec = hist => hist && hist.length ? `\nuntil：这个开场白发生的时候，下面这些阶段里已经过完的最后一个是第几个，填数字。还一个都没发生填 0；IF 线填分岔之前的最后一个；平行世界里原著的经历不算数，填 0。\n${hist.map((h, i) => (i + 1) + ". " + h.stage).join("\n")}` : "";
  // 关系阶段：{{char}} 对 {{user}} 一步步走到哪、每一段做到哪为止。只有单人卡有（世界卡里每个人对 {{user}} 的态度各不一样，排不成一条线）
  const relSpec = o => o.type !== "single" ? "" : `relationship：{{char}} 和 {{user}} 的关系阶段，4 到 6 段，从最生疏的一段排到最亲近的一段。${o.role === "replace" ? `照书里「${o.char || "{{char}}"}」和「${o.who}」的关系实际是怎么一步步走过来的分段。` : `{{user}} 是外来的人，照「${o.char || "{{char}}"}」这种人会怎么一步步对一个生人放下戒心来分段，依据是书里他对别人由生到熟的样子。`}每段四样，各 60 字以内：stage（阶段名，8 字以内）、enter（发生了什么才算走到这一段，要是一件具体的事，不能是「好感够了」这种话）、can（这一段里他最多做到哪一步：会主动做什么、怎么说话，写行为）、wont（这一段里他还不会做的事）。`;
  const encSpec = o => `encounters：偶遇条目，3 到 5 条，用来让重要人物在该出现的地方自然出场。挑书里${o.type === "single" ? "{{char}} 和其他" : ""}重要人物常待的地点，每条四样：place（地点名）、keys（聊天里一提到就触发的词，2 到 4 个，地点名和它的别称）、who（在这里会碰到谁）、content（80 字以内：{{user}} 头一回到这里、又还没和这个人打过照面时，他多半正在这里做什么、怎么自然地出现在场景里；只让人出现，接下来怎么互动由 {{user}} 定；最后一句写「已经认识就不用管这条」）。`;
  const relFmt = o => (o.type === "single" ? ',"relationship":[{"stage":"阶段名","enter":"……","can":"……","wont":"……"}]' : "") + ',"encounters":[{"place":"地点","keys":["……"],"who":"人名","content":"……"}]';
  const normRel = v => listOf(v).filter(x => x && typeof x === "object" && (str(x.can) || str(x.wont) || str(x.enter))).map((x, i) => ({ stage: cleanLabel(x.stage || x.name).slice(0, 12) || ("第" + (i + 1) + "段"), enter: str(x.enter || x.condition), can: str(x.can || x.does || x.upper), wont: str(x.wont || x.lower) })).slice(0, 8);
  const normEnc = v => listOf(v).filter(x => x && typeof x === "object" && str(x.place || x.name) && str(x.content)).map(x => {
    const place = cleanLabel(x.place || x.name), ks = Array.isArray(x.keys) ? x.keys.map(str) : str(x.keys).split(/[,，、;；\s]+/);
    return { title: "偶遇｜" + place, keys: [...new Set([place].concat(ks).filter(Boolean))].slice(0, 6), content: "【偶遇·" + place + (str(x.who) ? "｜会碰到：" + str(x.who).slice(0, 30) : "") + "】" + str(x.content), blue: false };
  }).slice(0, 8);
  const relStartSpec = rel => rel && rel.length ? `\nrel：这个开场白开始的时候，{{char}} 和 {{user}} 处在下面第几个关系阶段，填数字。两人还不认识、或者这条线上要从头认识，填 1。\n${rel.map((r, i) => (i + 1) + ". " + r.stage + (r.enter ? "（" + r.enter.slice(0, 40) + "）" : "")).join("\n")}` : "";
  const normHistory = v => listOf(v).filter(x => x && typeof x === "object" && str(x.content)).map((x, i) => ({ stage: str(x.stage || x.name || x.title).slice(0, 24) || ("阶段" + (i + 1)), content: str(x.content) })).slice(0, 12);
  // 每个开场白换一种写法：切入方式和基调在出点子时就定下来，免得十个开场白一个骨架
  const FORMS = `- 冷开头：一两行交代一个荒唐或要命的前提（好消息和坏消息、这是某件事之后的第几天），马上进现场
- 旁人的眼睛：先从配角或路人那边看见这两个人
- 贴着心思走：跟着书里某个人的念头进场，夹几句他没说出口的心里话
- 从「你」的处境写起：用第二人称交代你在哪、刚发生了什么
- 一句台词甩出来，再补人在哪儿
- 别的文体打头：短信、群聊、公告、日记、弹幕、新闻、任务提示
- 一件东西或一个地方的来历打头
- 从很久以后回头看这一天`;
  const lineExtra = ln => (ln.form ? "\n切入方式：" + ln.form + "。" : "") + (ln.tone ? "\n基调：" + ln.tone + "。" : "") + (ln.teaser ? "\n目录里给它配的一句话：" + ln.teaser : "");
  const greetingSpec = o => `greeting：开场白正文，${LEN[o.len] || LEN.std}。它是一场戏的开头，读起来要像这本小说里的一段，不要像照着模板填出来的简介。
   · 人称：用「你」指 {{user}}（要用名字的地方写 {{user}}），${o.type === "single" ? "用第三人称写 {{char}}" : "旁白用第三人称写其他人"}。可以交代你此刻在哪、手里有什么、之前发生过什么；不替你说新的台词、做新的决定、写心里怎么想。叙述多站在书里的人那一边去看「你」：他怎么等你、怎么看你，嘴上说的和心里想的差了多少。
   · 第一句就是钩子：一句短的、带着事的话（一个事实、一个前提、一句台词、一条消息），三行之内让人看明白这场戏的前提是什么。切入方式和基调照这个开场白自己的安排来，没安排的自己挑一种；不要从天气、季节和环境写起：
${FORMS}
   · 让人先动起来、说起话来：至少有一段像样的对话或一件具体的事，配角可以出场，可以有笑点。前情只在用得上的地方带一句，不要先铺一大段背景再开始。
   · 分段要碎（开场白的分段以这一条为准）：多数段落只有一两句，大约三分之一的段落是一句话甚至几个字独占一行，偶尔才来一段长的；每句对话单独成段。有文风预设时听文风的。
   · 书里的人没说出口的心里话可以单独成行，用 *星号* 包起来，嘴上一套心里一套的时候最好用。书里有标志性的东西（提示音、弹幕、口头禅、固定的梗）就用上。
   · 结尾留一个你不得不接的东西：一句冲着你来的话，一个伸过来的动作，一件刚出的意外，一个悬着没落地的事实（还剩几天、门外是谁），或者一句好笑的收尾。不总结，不抒情收尾。`;
  const styleUse = st => st && str(st.text) ? `\n叙述照下面这份文风预设来写。只学写法，里面的术语和示例不要写进正文：\n<writing_style>\n${str(st.text).slice(0, 9000)}\n</writing_style>\n` : "";
  const teaserSpec = `teaser：一句最能代表这个开场的台词或钩子，30 字以内，放在开场目录里给人挑。`;
  const lineEntrySpec = o => `entries：一到三条只在这条世界线生效的世界书条目，每条 200 字以内，客观陈述。必须有一条标题叫「此刻的处境」：现在是什么时候、在哪儿，主要人物各自的状态、彼此关系走到哪一步，{{char}} 此刻知道什么、不知道什么${o.role === "replace" ? `，以及「${o.who}」这个身份此刻的处境` : ""}。IF 线和平行世界再加一条，写清改动了什么、哪些原著设定作废。`;
  const ideaSpec = (o, n, have) => `一共 ${n} 个，要拉开差距，别都是一个味道。大致覆盖：
- 原著里的关键时刻：开头、关系的转折、最难的时候、结局之后。
- IF 线：某个关键选择走了另一边。
- 平行世界或身份对调：换个时代、换个行当，或者 {{user}} 来自别处、书里的人来到现实。
- 一两个轻松日常或好笑的，一两个情绪重的。
每个点子要能一眼看出这场戏的看点，不要「日常相处」这种空泛的。贴着这本书的人物和关系来想，用上书里特有的东西（某个地点、某件旧事、某个只有他们懂的梗）。${o.focus ? "\n玩的人想要的方向：" + o.focus + "。" : ""}${have.length ? "\n已经有的这些不要重复：" + have.join("、") + "。" : ""}
每个点子给六样：label（小标题，12 字以内，像章节名）、teaser（一句台词或一句钩子，30 字以内）、kind（canon、if、au 三选一）、form（切入方式）、tone（基调，两到四个字，比如好笑、别扭、暧昧、压着火、温吞、紧张）、premise（一两句话说清：什么时候、发生了什么、和原著哪里不同）。
form 从下面挑，也可以自己想一种；这 ${n} 个点子的切入方式和基调都要错开，同一种切入方式最多用两次：
${FORMS}`;

  function basePrompt(o, book, material) {
    return `你是 SillyTavern（酒馆）角色卡作者。根据下面的设定资料，为小说《${book}》写一张角色卡的基础部分。所有文字用自己的话写，不照抄小说原文。

${whoIsChar(o)}
${whoIsUser(o)}

${descSpec(o)}
${personaSpec(o)}
${relSpec(o)}
${encSpec(o)}

${HUMAN}

设定资料：
${material}

只回复 JSON，文字里要用引号时用「」或“”，不要用英文双引号。格式：
{"char_name":"${o.type === "single" ? "角色名" : "卡名，一般用书名"}","world_overview":"世界观总纲，300 字以内：时代背景、规则或力量体系、主要势力格局","description":"见上面的要求","personality":"${o.type === "single" ? "性格要点，80 字以内，用短句，不堆形容词" : "这个故事的基调，60 字以内"}","scenario":"故事的常驻背景，100 字以内；不写具体哪一幕","mes_example":"两段示例对话，每段以 <START> 开头，下面是 {{user}}: 和 {{char}}: 的对白，让人听得出说话方式；自己写，不抄原文","user_persona":"见上面的要求"${historyFmt(o)}${relFmt(o)},"tags":["3 到 6 个标签"]}`;
  }
  function ideasPrompt(o, book, base, material, n, have) {
    return `你在给小说《${book}》的酒馆角色卡想开场白的点子。先不写正文，只出点子，给玩的人挑。

${whoIsChar(o)}
${whoIsUser(o)}
卡的基础设定：
${str(base.description).slice(0, 700)}

${ideaSpec(o, n, have)}

资料（人物经历按故事先后排列）：
${material}

只回复 JSON，文字里要用引号时用「」或“”，不要用英文双引号。格式：{"ideas":[{"label":"小标题","teaser":"一句钩子","kind":"canon","form":"切入方式","tone":"基调","premise":"一两句话"}]}`;
  }
  function linePrompt(o, ln, book, base, material, style, heads, hist, rel) {
    return `你在给小说《${book}》的酒馆角色卡写一个开场白，以及只在这个开场白下生效的世界书条目。用自己的话写，不照抄原文。

${whoIsChar(o)}
${whoIsUser(o)}
卡的基础设定已经写好，要和它保持一致：
${str(base.description).slice(0, 900)}

这个开场白叫「${ln.label}」。${lineDesc(ln)}${lineExtra(ln)}${heads && heads.length ? "\n这张卡里已经写好的开场白是这样起头的，这一个换一种起头，段落的排法和结尾的方式也别跟它们一样：\n" + heads.map(x => "- " + x).join("\n") : ""}

要写三样东西：
1. ${greetingSpec(o)}
2. ${teaserSpec}
3. ${lineEntrySpec(o)}${untilSpec(hist)}${relStartSpec(rel)}
${styleUse(style)}
${HUMAN}

资料（人物经历按故事先后排列，用来判断这个时间点上发生过什么）：
${material}

只回复 JSON，文字里要用引号时用「」或“”，不要用英文双引号。格式：{"greeting":"开场白正文","teaser":"一句钩子","entries":[{"title":"此刻的处境","content":"……"}]${hist && hist.length ? ',"until":0' : ""}${rel && rel.length ? ',"rel":1' : ""}}`;
  }
  function stylePrompt(book, excerpts, size) {
    return `下面是小说《${book}》里抽出来的几段原文。${styleSpec(size)}

原文片段：
${excerpts.map((x, i) => "【片段 " + (i + 1) + "】\n" + x).join("\n\n")}`;
  }
  function manualStylePrompt(book, cont, size) {
    return `${cont ? "我们接着做小说《" + book + "》的酒馆角色卡（小说文本在这个对话前面；要是新开的对话，我会把 TXT 一起发给你）。现在单独做一件事：" : "我上传了小说《" + book + "》的文本（见附件）。请通读后做一件事："}

${styleSpec(size)}`;
  }
  // 手动第一步：基础设定 + 世界书 +（文风）+ 开场点子。开场白正文放到第二步分批写，免得一次写不完
  function manualPrompt(o, book, fullText) {
    const sec = ["一、这张卡\n" + whoIsChar(o) + "\n" + whoIsUser(o) + "\n" + descSpec(o) + "\n" + personaSpec(o),
    "二、世界书（lore）。从全书整理 20 到 40 条设定：主要人物" + (o.type === "single" ? "（{{char}} 本人除外）" : "") + "、地点、势力、物件、规则、重要往事。每条写 name、type（角色／地点／势力／物品／设定／事件 之一）、keys（聊天里一提到就该想起它的词，2 到 5 个，包括别名和称呼）、content（150 字以内，客观第三人称）。\n另外" + (o.type === "single" ? "两" : "一") + "样也会做成世界书条目：" + (o.type === "single" ? "\n" + relSpec(o) : "") + "\n" + encSpec(o)];
    if (o.aiN) sec.push("三、开场白的点子（ideas）。先不写正文，只出点子。" + ideaSpec(o, o.aiN, o.lines.map(l => l.label)));
    return `我${fullText ? "在这条消息最后贴了" : "上传了"}小说《${book}》的文本${fullText ? "" : "（见附件）"}。请通读后，帮我准备一张 SillyTavern（酒馆）角色卡。所有文字用你自己的话写，不要照抄小说原文。

${sec.join("\n\n")}

${HUMAN}

最后只回复一个 JSON 代码块，不要别的话。文字里要用引号时用「」或“”，不要用英文双引号。格式：
{"char_name":"${o.type === "single" ? "角色名" : "卡名，一般用书名"}","world_overview":"世界观总纲，300 字以内","description":"……","personality":"${o.type === "single" ? "性格要点，80 字以内" : "故事基调，60 字以内"}","scenario":"故事的常驻背景，100 字以内","mes_example":"两段示例对话，每段以 <START> 开头","user_persona":"……"${historyFmt(o)}${relFmt(o)},"tags":["3 到 6 个标签"],"lore":[{"name":"……","type":"角色","keys":["……"],"content":"……"}]${o.aiN ? ',"ideas":[{"label":"小标题","teaser":"一句钩子","kind":"canon","form":"切入方式","tone":"基调","premise":"一两句话"}]' : ""}}${fullText ? "\n\n小说全文：\n<<<\n" + fullText + "\n>>>" : ""}`;
  }
  const optsOf = lib => ({ type: lib.opts.type, role: lib.opts.role, who: lib.opts.who, char: lib.opts.char || lib.card.name, len: lib.opts.len || "std", focus: lib.opts.focus || "" });
  // 手动第二步：写选中的几个开场白
  // 已经写好的开场白各自的第一句，给模型看了好避开同样的起头
  const headsOf = lib => lib.card.greetings.filter(g => g.kind !== "blank" && str(g.text)).map(g => str(g.text).split(/\n/)[0].slice(0, 40)).slice(-12);
  function manualWritePrompt(lib, picks) {
    const o = optsOf(lib), heads = headsOf(lib);
    return `我们接着做小说《${lib.book}》的酒馆角色卡（小说文本在这个对话前面；要是新开的对话，我会把 TXT 一起发给你）。现在写下面 ${picks.length} 个开场白。用你自己的话写，不照抄原文。

${whoIsChar(o)}
${whoIsUser(o)}
卡的基础设定已经写好，要和它保持一致：
${str(lib.card.description).slice(0, 900)}

要写的开场白（回复里的 label 要和下面的名字完全一样）：
${picks.map((ln, i) => (i + 1) + ". " + ln.label + "：" + lineDesc(ln) + lineExtra(ln).replace(/\n/g, " ")).join("\n")}

每个开场白写三样东西：
1. ${greetingSpec(o)}
2. ${teaserSpec}
3. ${lineEntrySpec(o)}${untilSpec(lib.history)}${relStartSpec(lib.rel)}

这 ${picks.length} 个开场白要一眼看得出是不同的写法：第一句的类型、段落的排法、结尾的方式都不许重复。${heads.length ? "\n这张卡里已经写好的开场白是这样起头的，也别和它们撞：\n" + heads.map(x => "- " + x).join("\n") : ""}
${styleUse(lib.style)}
${HUMAN}

只回复一个 JSON 代码块，不要别的话。文字里要用引号时用「」或“”，不要用英文双引号。格式：
{"lines":[{"label":"开场白的名字","teaser":"一句钩子","greeting":"开场白正文","entries":[{"title":"此刻的处境","content":"……"}]${lib.history && lib.history.length ? ',"until":0' : ""}${lib.rel && lib.rel.length ? ',"rel":1' : ""}}]}`;
  }
  function manualRelPrompt(lib) {
    const o = optsOf(lib);
    return `我们接着做小说《${lib.book}》的酒馆角色卡（小说文本在这个对话前面；要是新开的对话，我会把 TXT 一起发给你）。现在补${o.type === "single" ? "两" : "一"}样会做成世界书条目的东西。用你自己的话写，不照抄原文。

${whoIsChar(o)}
${whoIsUser(o)}
${relSpec(o)}
${encSpec(o)}

只回复一个 JSON 代码块，不要别的话。文字里要用引号时用「」或“”，不要用英文双引号。格式：
{${relFmt(o).slice(1)}}`;
  }
  function manualPersonaPrompt(lib) {
    const o = Object.assign(optsOf(lib), { role: "replace", who: lib.opts.who || "{{user}} 顶替的那个人" });
    return `我们接着做小说《${lib.book}》的酒馆角色卡（小说文本在这个对话前面；要是新开的对话，我会把 TXT 一起发给你）。现在单独做一件事：重写 {{user}} 的人设，并把原著经历单独列出来。用你自己的话写，不照抄原文。

${personaSpec(o)}

只回复一个 JSON 代码块，不要别的话。文字里要用引号时用「」或“”，不要用英文双引号。格式：
{"user_persona":"……","user_history":[{"stage":"阶段名","content":"……"}]}`;
  }
  function manualIdeasPrompt(lib, n) {
    const o = optsOf(lib), have = lib.card.greetings.map(g => g.label).concat(arr(lib.ideas).map(x => x.label));
    return `我们接着做小说《${lib.book}》的酒馆角色卡（小说文本在这个对话前面；要是新开的对话，我会把 TXT 一起发给你）。再帮我想一批开场白的点子，先不写正文。

${whoIsChar(o)}
${whoIsUser(o)}

${ideaSpec(o, n, have)}

只回复一个 JSON 代码块，文字里要用引号时用「」或“”，不要用英文双引号。格式：{"ideas":[{"label":"小标题","teaser":"一句钩子","kind":"canon","form":"切入方式","tone":"基调","premise":"一两句话"}]}`;
  }

  /* ───────── 把模型给的东西整理成卡库里的一张卡 ───────── */
  const BLANK = () => ({ label: "空白开场", kind: "blank", note: "", teaser: "留给你自己写第一幕", text: "（空白开场。把这段话改成你想要的第一幕，或者直接发出你的第一句话，故事从你写的地方开始。）" });
  function normIdeas(list, names, picked) {
    return listOf(list).filter(x => x && typeof x === "object" && str(x.label || x.title)).map(x => ({
      label: uniq(cleanLabel(x.label || x.title), names), teaser: str(x.teaser).slice(0, 60), kind: normKind(x.kind), form: str(x.form).slice(0, 40), tone: str(x.tone).slice(0, 12), note: str(x.premise || x.note), picked: picked !== false
    }));
  }
  const normEntries = es => (Array.isArray(es) ? es : (es && typeof es === "object") ? (("content" in es) ? [es] : Object.keys(es).map(k => ({ title: k, content: es[k] }))) : (str(es) ? [es] : []))
    .map(e => typeof e === "string" ? { title: "", content: e } : e).filter(e => e && str(e.content));
  const namesOf = lib => new Set(lib.card.greetings.map(g => g.label).concat(arr(lib.ideas).map(x => x.label)));
  // 往卡里加一个写好的开场白（放在空白开场前面），连同它专属的条目
  function putGreeting(lib, g) {
    const gs = lib.card.greetings, at = gs.findIndex(x => x.kind === "blank"), pos = at < 0 ? gs.length : at;
    for (const e of lib.entries) if (e.line != null && e.line >= pos) e.line++;
    gs.splice(pos, 0, g); return pos;
  }
  function addGreeting(lib, ln, res) {
    const pos = putGreeting(lib, { label: ln.label, kind: ln.kind || "", note: ln.note || "", teaser: str(ln.teaser) || str(res.teaser).slice(0, 60), text: str(res.greeting), until: Math.max(0, Math.min(arr(lib.history).length, Math.round(+res.until) || 0)), rel: Math.max(0, Math.min(arr(lib.rel).length, Math.round(+res.rel) || 0)) });
    for (const x of normEntries(res.entries)) lib.entries.push({ title: ln.label + "｜" + (str(x.title) || "这条线的设定"), keys: [], content: str(x.content), blue: false, line: pos });
  }
  function makeLib(o, book, bookMeta, base, written, ideas, lore, style) {
    const lib = {
      id: newId("c"), created: Date.now(), book, bookId: (bookMeta && bookMeta.id) || "", src: (bookMeta && bookMeta.platform) || "", mode: o.mode,
      opts: { type: o.type, role: o.role, who: o.who, char: o.char, len: o.len, focus: o.focus, styleSize: o.styleSize || "short", index: !!o.index, jump: true, personaInBook: true },
      card: {
        name: str(base.char_name) || o.char || book, description: str(base.description), personality: str(base.personality), scenario: str(base.scenario),
        mes_example: str(base.mes_example), persona: personaText(base.user_persona), tags: arr(base.tags).map(String).slice(0, 8), greetings: []
      },
      entries: [{ title: "世界观总纲", keys: [], content: str(base.world_overview), blue: true, line: null }].concat(lore.concat(normEnc(base.encounters)).map(e => ({ title: e.title, keys: e.keys, content: e.content, blue: !!e.blue, line: null }))).filter(e => e.content),
      ideas: ideas || [],
      history: normHistory(base.user_history),
      rel: o.type === "single" ? normRel(base.relationship) : [],
      style: style ? { name: style.name, text: style.text } : null
    };
    if (o.blank) lib.card.greetings.push(BLANK());
    for (const w of written) addGreeting(lib, w.line, w.res);
    return lib;
  }
  function nextStep(lib) {
    if (lib.todoStyle) return { kind: "style", text: manualStylePrompt(lib.book, true, lib.opts.styleSize), say: "第 2 步（提炼文风）的提示词已复制，发给 AI，回复粘到下面。" };
    const ps = arr(lib.ideas).filter(d => d.picked !== false); if (!ps.length) return null;
    const batch = ps.slice(0, BATCH_N[lib.opts.len] || 3);
    return { kind: "write", text: manualWritePrompt(lib, batch), say: "第 3 步的提示词已复制，这批写 " + batch.length + " 个：" + batch.map(x => x.label).join("、") + "。发给 AI，回复粘到下面。" + (ps.length > batch.length ? "还剩 " + (ps.length - batch.length) + " 个。" : "") };
  }
  const matFromLib = lib => lib.entries.filter(e => e.line == null).slice(0, 40).map(e => e.content.slice(0, 300)).join("\n");

  /* 接口做法的最后几步（被 index.html 的 cardRun 调用）。S 里已有提取好的设定 S.ents */
  async function finishApi(S, hit, want, h) {
    const o = Object.assign({}, S.opts, { char: S.opts.type === "single" ? want : "" });
    if (o.type === "single" && o.role === "replace" && (want === o.who || (hit && hit.keys.includes(o.who))))
      throw { code: "conflict", message: "AI 演的「" + want + "」和你要顶替的「" + o.who + "」是同一个人。换一个角色给 AI 演，或者把卡的类型改成世界卡，再点“开始生成”。" };
    const pick = S.ents.slice(0, 30); if (hit && !pick.includes(hit)) pick.push(hit);
    const sample = (ns, n) => ns.length <= n ? ns : Array.from({ length: n }, (_, k) => ns[Math.floor(k * ns.length / n)]);
    const mains = S.ents.filter(e => e.type === "角色").slice(0, 4); if (hit && !mains.includes(hit)) mains.unshift(hit);
    const material = pick.map(e => "【" + e.name + "｜" + e.type + "】" + String(e.content).slice(0, 400)).join("\n");
    const arcs = mains.map(e => "〈" + e.name + "的经历〉\n" + sample(e.notes, 30).map(x => "- " + String(x).slice(0, 120)).join("\n")).join("\n\n");
    const mat = material + "\n\n" + arcs;
    const hot = async p => parseJson(await apiText(p, undefined, 0.9));      // 想点子、写开场白用高一点的温度，不然十个一个味
    let step = 0;

    if (!S.base) {
      if (S.stop) throw { code: "cancelled" };
      h.setMsg("正在写角色卡的基础设定");
      const c = await h.ask(basePrompt(o, S.name, material));
      if (!c || typeof c !== "object" || Array.isArray(c) || !str(c.description)) throw { code: "invalid_json" };
      S.base = c;
    }
    if (h.tick) h.tick(++step);
    if (o.aiN) {
      if (!S.ideas) {
        if (S.stop) throw { code: "cancelled" };
        h.setMsg("正在想 " + o.aiN + " 个开场白的点子");
        const r = await hot(ideasPrompt(o, S.name, S.base, mat, o.aiN, o.lines.map(l => l.label)));
        const got = normIdeas(r && r.ideas, new Set(o.lines.map(l => l.label).concat(["空白开场"])), o.aiHow === "write");
        if (!got.length) throw { code: "invalid_json" };
        S.ideas = got.slice(0, o.aiN);
      }
      if (h.tick) h.tick(++step);
    }
    // 文风先定下来，后面写开场白时照着它写
    let style = null;
    if (o.style === "auto") {
      if (S.styleRes == null) {
        if (S.stop) throw { code: "cancelled" };
        h.setMsg("正在提炼这本书的文风");
        const n = S.chunks.length, idx = [...new Set([0, 1, 2, 3, 4].map(k => Math.min(n - 1, Math.floor(k * n / 5))))];
        const ex = idx.map(i => { const c = S.chunks[i]; const a = Math.max(0, Math.floor(c.length / 2) - 1100); return c.slice(a, a + 2200); });
        let ps = { name: "", text: "" };
        // 只有「模型没回内容」才跳过文风；密钥、网络这类错照常停下，点“继续”能接着来
        try { ps = pickStyle(await apiText(stylePrompt(S.name, ex, o.styleSize), undefined, 0.7)); } catch (e) { if (!(e && e.code === "empty_completion")) throw e; }
        if (ps.text.length < 200) { h.log("文风这一步模型没给出像样的内容，这张卡先不带文风，可以之后到文风库里再提炼"); ps = { name: "", text: "" }; }
        S.styleRes = ps.text; S.styleName = styleName(ps.name, S.name);
        if (S.styleRes) await styleUpsert(S.styleName, S.name, S.styleRes);
      }
      if (S.styleRes) style = { name: S.styleName || "《" + S.name + "》", text: S.styleRes };
    } else if (o.style) {
      const s = (await styleList()).find(x => x.id === o.style); if (s) style = { name: s.name, text: s.text };
    }
    // 这次要写的：你指定的那几个，加上（选了“直接全写”时）AI 想的全部
    if (!S.plan) S.plan = o.lines.map(l => Object.assign({}, l)).concat(o.aiHow === "write" ? (S.ideas || []) : []);
    for (let i = 0; i < S.plan.length; i++) {
      if (!S.lineRes[i]) {
        if (S.stop) throw { code: "cancelled" };
        h.setMsg("正在写开场白 " + (i + 1) + " / " + S.plan.length + "：" + S.plan[i].label);
        let r = null;
        for (let t = 0; t < 2 && !r; t++) {
          const heads = S.lineRes.slice(0, i).filter(x => x && x.greeting).map(x => str(x.greeting).split(/\n/)[0].slice(0, 40)).slice(-12);
          try { const v = await hot(linePrompt(o, S.plan[i], S.name, S.base, mat, style, heads, normHistory(S.base.user_history), o.type === "single" ? normRel(S.base.relationship) : [])); if (v && str(v.greeting)) r = v; }
          catch (e) { if (!(e && (e.code === "invalid_json" || e.code === "empty_completion"))) throw e; }   // 密钥、网络这类错照常停下，点“继续”接着来
          if (!r && S.stop) throw { code: "cancelled" };
        }
        if (!r) h.log("开场白「" + S.plan[i].label + "」模型两次都没写成，先留在卡的点子里，之后可以在卡里再写");
        S.lineRes[i] = r || { skip: true };
      }
      if (h.tick) h.tick(++step);
    }
    let blueLeft = h.blue;
    const lore = [];
    for (const e of S.ents) {
      if (o.type === "single" && e === hit) continue;
      const blue = e.type === "设定" && blueLeft > 0; if (blue) blueLeft--;
      lore.push({ title: e.type + "｜" + e.name, keys: e.keys, content: "【" + e.name + "】" + e.content, blue });
    }
    const written = S.plan.map((line, i) => ({ line, res: S.lineRes[i] })).filter(w => !w.res.skip);
    const left = (o.aiHow === "pick" ? (S.ideas || []) : []).concat(S.plan.filter((line, i) => S.lineRes[i].skip).map(l => ({ label: l.label, teaser: l.teaser || "", kind: l.kind, form: l.form || "", tone: l.tone || "", note: l.note || "", picked: true })));
    const lib = makeLib(o, S.name, BOOKS.find(b => b.id === S.bookId), S.base, written, left, lore, style);
    await cardPut(lib);
    try { await kvPut(K_MAT + lib.id, mat); } catch (e) { }
    if (S.coverFile) { try { await kvPut(K_IMG + lib.id, new Blob([await coverPng(S.coverFile)], { type: "image/png" })); } catch (e) { h.log("封面图用不了，先用默认图，可以在卡库里再换"); } }
    S.lib = lib;
    await drawLib(); await drawStyles(); await drawStyleSelect();
    return lib;
  }

  /* 手动做法：把 AI 的回复认出来 */
  // 比 parseJson 宽容：挨个试每个代码块，再试最外层的大括号；字符串里没转义的换行也修一下
  function parseLoose(text) {
    const raw = String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "");
    const cands = [];
    for (const m of raw.matchAll(/```(?:json|JSON)?\s*([\s\S]*?)```/g)) cands.push(m[1].trim());
    const a = raw.search(/\{\s*"/), b = raw.lastIndexOf("}");
    if (a >= 0 && b > a) cands.push(raw.slice(a, b + 1));
    const fixNl = t => {
      let out = "", inStr = false, esc = false;
      for (const ch of t) {
        if (inStr) {
          if (esc) { esc = false; out += ch; } else if (ch === "\\") { esc = true; out += ch; } else if (ch === '"') { inStr = false; out += ch; }
          else if (ch === "\n") out += "\\n"; else if (ch === "\r") out += ""; else if (ch === "\t") out += "\\t"; else out += ch;
        } else { if (ch === '"') inStr = true; out += ch; }
      }
      return out;
    };
    // 文字里夹着没转义的双引号（AI 写台词时最常犯）：一个引号后面跟的不是「, 下一项」「:」「}」「]」，就当它是正文里的引号，补上转义
    const fixQuotes = t => {
      let out = "", inStr = false;
      for (let i = 0; i < t.length; i++) {
        const ch = t[i];
        if (!inStr) { if (ch === '"') inStr = true; out += ch; continue; }
        if (ch === "\\") { out += ch + (t[i + 1] || ""); i++; continue; }
        if (ch === "\n") { out += "\\n"; continue; } if (ch === "\r") continue; if (ch === "\t") { out += "\\t"; continue; }
        if (ch !== '"') { out += ch; continue; }
        const rest = t.slice(i + 1), m = rest.match(/^\s*(.)/), nx = m ? m[1] : "";
        const end = !nx || nx === ":" || nx === "}" || nx === "]" || (nx === "," && /^\s*,\s*(["{\[\d\-tfn}\]]|$)/.test(rest));
        if (end) { inStr = false; out += ch; } else out += "\\\"";
      }
      return out;
    };
    let best = null;
    for (const c of cands) for (const t of [c, fixNl(c), fixNl(c).replace(/,\s*([}\]])/g, "$1"), fixQuotes(c), fixQuotes(c).replace(/,\s*([}\]])/g, "$1")]) {
      try { const v = JSON.parse(t); if (v && typeof v === "object" && !Array.isArray(v)) { if (v.description || v.lines || v.ideas || v.writing_style || v.user_persona) return v; best = best || v; } break; } catch (e) { }
    }
    if (best) return best;
    throw new Error("没认出来：这段回复的格式有破损，自动修也没修好。请让 AI 只用一个 JSON 代码块重新发一次（提醒它：文字里的双引号要写成「」或加反斜杠），再整段粘进来。");
  }
  // 把回复里写好的开场白收进卡里：按名字对上点子（对上的点子划掉），对不上的按它自己的名字另收
  function takeLines(lib, v) {
    const got = listOf(v.lines).filter(x => x && typeof x === "object" && str(x.greeting));
    let n = 0;
    for (const x of got) {
      const k = labelKey(x.label), k2 = k.replace(/^(第?[\d一二三四五六七八九十]+[个条]?[.．、:：)）\-]*)/, "");
      let ii = lib.ideas.findIndex(d => labelKey(d.label) === k);
      if (ii < 0 && k2.length >= 2) { const near = lib.ideas.map((d, n) => n).filter(n => { const dk = labelKey(lib.ideas[n].label); return dk === k2 || (dk.length >= 2 && (k2.includes(dk) || dk.includes(k2))); }); if (near.length === 1) ii = near[0]; }   // 只有唯一对得上时才配，宁可另收也不配错
      let ln;
      if (ii >= 0) { ln = lib.ideas[ii]; lib.ideas.splice(ii, 1); }
      else {
        if (lib.card.greetings.some(g => labelKey(g.label) === k && str(g.text))) continue;      // 这个已经写过了，不重复收
        ln = { label: uniq(cleanLabel(x.label) || "开场", namesOf(lib)), kind: normKind(x.kind || ""), note: str(x.premise), teaser: "" };
      }
      addGreeting(lib, ln, x); n++;
    }
    return n;
  }
  // 第一步的回复：基础设定 + 世界书 + 点子（AI 要是顺手把开场白也写了，一并收下）
  function parseManual(text, o, book, bookMeta) {
    const v = parseLoose(text);
    if (!str(v.description)) throw new Error("回复里没有角色描述（description），可能没写完。让 AI 接着写完整再粘一次。");
    let blueLeft = 3;
    const lore = listOf(v.lore).filter(x => x && typeof x === "object" && str(x.name || x.title) && str(x.content)).map(x => {
      const name = str(x.name || x.title), type = str(x.type) || "设定", blue = type === "设定" && blueLeft > 0; if (blue) blueLeft--;
      const ks = Array.isArray(x.keys) ? x.keys.map(str) : str(x.keys).split(/[,，、;；\s]+/);
      const keys = [...new Set([name].concat(ks).filter(Boolean))].slice(0, 10);
      return { title: type + "｜" + name, keys, content: "【" + name + "】" + str(x.content), blue };
    });
    const ps = str(v.writing_style) ? pickStyle(str(v.writing_style)) : { name: "", text: "" }, st = ps.text;
    const names = new Set(o.lines.map(l => l.label).concat(["空白开场"]));
    // 你指定的开场排前面、默认勾上；AI 想的在后面，选了“直接全写”也默认勾上
    const ideas = o.lines.map(l => ({ label: l.label, teaser: "", kind: l.kind, note: l.note, picked: true })).concat(normIdeas(v.ideas, names, o.aiHow === "write"));
    const lib = makeLib(o, book, bookMeta, v, [], ideas, lore, st ? { name: styleName(ps.name, book), text: st } : null);
    if (o.style === "auto" && !st) lib.todoStyle = true;        // 文风单独一步提炼，免得第一步回得太长写不完
    const added = takeLines(lib, v);
    return { lib, styleText: st, added };
  }

  /* ───────── 导出成酒馆格式 ─────────
     only：null = 整张卡（多个开场白时，每条线的条目绑在各自的开场白上）；数字 = 只要这一条线 */
  const noCmt = v => String(v || "").replace(/--+/g, "—").replace(/[<>$`]/g, "").replace(/\{\{|\}\}/g, "").replace(/\s+/g, " ").trim();
  // 每个开场白开头放两行看不见的注释：标题和一句话。标题那行同时是这条线专属设定的触发词
  const titleKey = label => "<!-- title: " + noCmt(label) + " -->";
  const styleBlock = st => /<usage>|<voice>|<craft>/.test(st.text) ? "<writing_style>\n\n[" + sName(st.name).replace(/[\[\]]/g, "") + "]\n\n" + st.text.trim() + "\n\n</writing_style>"
    : '<writing_style name="' + sName(st.name).replace(/"/g, "") + '">\n' + st.text.trim() + "\n</writing_style>";
  // 人设模板里没填的项不占世界书的字数：去掉空值的行和落空的上级键
  function yamlTrim(text) {
    let ls = String(text || "").split(/\r?\n/).map(l => l.replace(/\s+#\s.*$/, "")).filter(l => !/^\s*(-|[\w一-龥]+:)\s*(""|''|“\s*”|"\s*"|"“\s*”")\s*$/.test(l));
    const ind = l => l.match(/^\s*/)[0].length;
    for (let pass = 0; pass < 4; pass++) {
      ls = ls.filter((l, k) => {
        if (!/^\s*[\w一-龥]+:\s*$/.test(l)) return true;
        let n = k + 1; while (n < ls.length && !ls[n].trim()) n++;
        return n < ls.length && (ind(ls[n]) > ind(l) || (/^\s*-/.test(ls[n]) && ind(ls[n]) >= ind(l)));      // 列表项和上级键写在同一列也算它的
      });
    }
    return ls.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  const reEsc = v => String(v).replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
  // 可以点的开场目录：一小页 HTML，靠酒馆助手提供的接口切换开场白；没有酒馆助手时提示翻到第几页
  function dirHtml(title, items) {
    const data = JSON.stringify(items).replace(/</g, "\\u003c").replace(/\$/g, "");
    return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n<style>\n'
      + 'body{margin:0;padding:12px;font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:transparent;color:#e9e6df}\n'
      + '.box{max-width:560px;margin:0 auto;border:1px solid rgba(255,255,255,.14);border-radius:14px;background:#1b1c20;overflow:hidden}\n'
      + 'h1{font-size:17px;margin:0;padding:16px 16px 2px}\n.sub{padding:0 16px 12px;color:#9c9a90;font-size:13px}\n'
      + '.it{display:block;width:100%;box-sizing:border-box;text-align:left;background:none;border:0;border-top:1px solid rgba(255,255,255,.08);padding:12px 16px;color:inherit;font:inherit;cursor:pointer}\n'
      + '.it:active{background:rgba(255,255,255,.07)}\n.n{color:#9c9a90;font-size:12px;margin-right:8px}\n.t{font-weight:600}\n.d{display:block;color:#bbb8ad;font-size:13px;margin-top:2px}\n'
      + '.tip{padding:10px 16px;color:#9c9a90;font-size:12px;border-top:1px solid rgba(255,255,255,.08)}\n</style>\n</head>\n<body>\n<div class="box">\n<h1></h1>\n<div class="sub">点一个开场直接跳过去，再发出你的第一句话。</div>\n<div id="list"></div>\n<div class="tip" id="tip">点了没反应的话，向右滑动到对应的那一页。</div>\n</div>\n<script>\n'
      + 'var title = ' + JSON.stringify(noCmt(title)) + ';\nvar items = ' + data + ';\n'
      + 'document.querySelector("h1").textContent = title;\n'
      + 'function fail(k){ document.getElementById("tip").textContent = "这里不能直接跳转，请向右滑动到第 " + (k + 1) + " 页。"; }\n'
      + 'function old(k){\n  if (typeof getChatMessages !== "function" || typeof setChatMessage !== "function") { fail(k); return; }\n'
      + '  Promise.resolve(getChatMessages("0", { include_swipes: true, include_swipe: true })).then(function(ms){\n    var sw = ms && ms[0] && ms[0].swipes;\n    if (!sw || sw[k] == null) { fail(k); return; }\n'
      + '    return setChatMessage(sw[k], 0, { swipe_id: k, refresh: "display_and_render_current" });\n  }).catch(function(){ fail(k); });\n}\n'
      + 'function go(k){\n  try {\n    if (typeof setChatMessages === "function") { Promise.resolve(setChatMessages([{ message_id: 0, swipe_id: k }])).catch(function(){ old(k); }); return; }\n    old(k);\n  } catch (e) { fail(k); }\n}\n'
      + 'var box = document.getElementById("list");\nitems.forEach(function(it){\n  var b = document.createElement("button"); b.className = "it"; b.type = "button";\n'
      + '  var n = document.createElement("span"); n.className = "n"; n.textContent = "第 " + (it.k + 1) + " 页";\n  var t = document.createElement("span"); t.className = "t"; t.textContent = it.t;\n  b.appendChild(n); b.appendChild(t);\n'
      + '  if (it.d) { var d = document.createElement("span"); d.className = "d"; d.textContent = it.d; b.appendChild(d); }\n  b.onclick = function(){ go(it.k); };\n  box.appendChild(b);\n});\n</script>\n</body>\n</html>';
  }
  function build(lib, only) {
    const c = lib.card, all = c.greetings.map((g, i) => ({ g, i })).filter(x => str(x.g.text));
    const use = only == null ? all : all.filter(x => x.i === only);
    const bind = only == null && use.length > 1;       // 多个开场白：每条线的设定绑在各自的开场白上
    const greet = use.map(x => (bind ? titleKey(x.g.label) + "\n" + (noCmt(x.g.teaser) ? "<!-- desc: " + noCmt(x.g.teaser) + " -->\n" : "") + "\n" : "") + x.g.text);
    // 第一页的开场目录。纯文字版列出每个开场在第几页；可点击版另带一条正则，把这段文字换成一小页能跳转的界面
    const index = bind && lib.opts.index === true, jump = index && lib.opts.jump !== false;
    const regex = [];
    if (index) {
      const mark = "【开场目录｜" + noCmt(c.name) + "】", end = "【目录完】";
      greet.unshift(mark + "\n向右滑动选一个开场，再发出你的第一句话。\n\n" + use.map((x, k) => "第 " + (k + 2) + " 页 · " + x.g.label + (x.g.teaser ? "\n　　" + x.g.teaser : "")).join("\n\n") + "\n\n" + end);
      if (jump) regex.push({
        id: "sf-dir-" + (lib.id || "x"), scriptName: "开场目录（可点击）", findRegex: "/" + reEsc(mark) + "[\\s\\S]*?" + reEsc(end) + "/s",
        replaceString: "```html\n" + dirHtml(c.name, use.map((x, k) => ({ k: k + 1, t: noCmt(x.g.label), d: noCmt(x.g.teaser) }))) + "\n```",
        trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null
      });
    }
    const list = [];
    const persona = /^(Basic_Info|Physical_Appearance|Personality|Background)\s*:/m.test(c.persona || "") ? yamlTrim(c.persona) : str(c.persona);
    if (persona && lib.opts.personaInBook !== false) list.push({ comment: "✨User 人设（可修改）", key: [], content: "<user_persona>\n以下是 {{user}} 的设定：\n" + persona + "\n</user_persona>", constant: true, position: 0, order: 90, scanDepth: null });
    // 原著经历按阶段做成条目：哪个开场白走到了这个阶段，就由那个开场白的标题注释触发；没走到的线上它不出现
    arr(lib.history).forEach((h, k) => {
      const on = use.filter(x => (+x.g.until || 0) >= k + 1);
      if (!on.length || !str(h.content)) return;
      const content = "【{{user}} 的经历·" + h.stage + "】" + h.content;
      list.push(bind ? { comment: "经历｜" + h.stage, key: on.map(x => titleKey(x.g.label)), content, constant: false, position: 0, order: 95, scanDepth: 1000, whole: false }
        : { comment: "经历｜" + h.stage, key: [], content, constant: true, position: 0, order: 95, scanDepth: null });
    });
    // 关系阶段：一条常驻的总表，加上每个开场白“从第几段开始”
    const rel = arr(lib.rel).map((r, i) => ({ r, i })).filter(x => str(x.r.can) || str(x.r.wont) || str(x.r.enter));
    if (rel.length && lib.opts.relInBook !== false) {
      list.push({ comment: "关系阶段", key: [], constant: true, position: 0, order: 96, scanDepth: null,
        content: "<relationship_stages>\n{{char}} 和 {{user}} 的关系分下面几段，一次只处在其中一段。\n"
          + rel.map(({ r, i }) => (i + 1) + ".「" + r.stage + "」" + [r.enter ? "走到这一段的条件：" + r.enter : "", r.can ? "会做到：" + r.can : "", r.wont ? "还不会：" + r.wont : ""].filter(Boolean).join("｜")).join("\n")
          + "\n规则：现在处在哪一段，以「关系起点」为准，没有就照开场白和已经发生的事判断。只做当前这一段「会做到」以内的事，「还不会」的事不做，{{user}} 主动要也一样。要到下一段，得先在剧情里发生那一段的条件里写的事，不因为 {{user}} 一句话就跳，也不跳段。\n</relationship_stages>" });
      rel.forEach(({ r, i: k }) => {
        const on = use.filter(x => (+x.g.rel || 0) === k + 1); if (!on.length) return;
        const content = "【关系起点】这条线开始时，{{char}} 和 {{user}} 处在关系阶段第 " + (k + 1) + " 段「" + r.stage + "」。";
        list.push(bind ? { comment: "关系起点｜" + r.stage, key: on.map(x => titleKey(x.g.label)), content, constant: false, position: 0, order: 97, scanDepth: 1000, whole: false }
          : { comment: "关系起点｜" + r.stage, key: [], content, constant: true, position: 0, order: 97, scanDepth: null });
      });
    }
    for (const e of lib.entries) {
      if (e.line != null) {
        if (!use.some(x => x.i === e.line)) continue;
        const g = c.greetings[e.line];
        // 绑在开场白上的条目：开场白开头那行标题注释是它的触发词，扫描深度拉满，这样聊多久都还在
        list.push(bind ? { comment: e.title, key: [titleKey(g.label)], content: e.content, constant: false, position: 1, order: 200, scanDepth: 1000, whole: false }
          : { comment: e.title, key: [], content: e.content, constant: true, position: 1, order: 200, scanDepth: null });
      } else {
        const keys = arr(e.keys).filter(Boolean);
        const blue = !!e.blue || !keys.length;
        list.push({ comment: e.title, key: blue ? [] : keys, content: e.content, constant: blue, position: blue ? 0 : 1, order: blue ? 100 : 50, scanDepth: null });
      }
    }
    if (lib.style && str(lib.style.text)) list.push({ comment: "文风｜" + lib.style.name, key: [], content: styleBlock(lib.style), constant: true, position: 4, depth: 2, order: 300, scanDepth: null });
    const wi = list.map((e, uid) => ({
      uid, key: e.key, keysecondary: [], comment: e.comment, content: e.content, constant: e.constant, vectorized: false, selective: true, selectiveLogic: 0,
      addMemo: true, order: e.order, position: e.position, disable: false, excludeRecursion: false, preventRecursion: false, delayUntilRecursion: false,
      probability: 100, useProbability: true, depth: e.depth == null ? 4 : e.depth, group: "", groupOverride: false, groupWeight: 100, scanDepth: e.scanDepth,
      caseSensitive: null, matchWholeWords: e.whole === false ? false : null, useGroupScoring: null, automationId: "", role: e.position === 4 ? 0 : null, sticky: 0, cooldown: 0, delay: 0, displayIndex: uid
    }));
    // 卡里内嵌的世界书，字段照酒馆自己导出的卡来排，导入时才会被认出来、提示绑定
    const bookEntries = wi.map(e => ({
      id: e.uid, keys: e.key, secondary_keys: [], comment: e.comment, content: e.content, constant: e.constant, selective: true, insertion_order: e.order,
      enabled: true, position: e.position === 0 ? "before_char" : "after_char", use_regex: true,
      extensions: {
        position: e.position, exclude_recursion: false, display_index: e.uid, probability: 100, useProbability: true, depth: e.depth, selectiveLogic: 0, outlet_name: "",
        group: "", group_override: false, group_weight: 100, prevent_recursion: false, delay_until_recursion: false, scan_depth: e.scanDepth,
        match_whole_words: e.matchWholeWords, use_group_scoring: false, case_sensitive: null, automation_id: "", role: 0, vectorized: false, sticky: 0, cooldown: 0, delay: 0,
        match_persona_description: false, match_character_description: false, match_character_personality: false, match_character_depth_prompt: false, match_scenario: false, match_creator_notes: false,
        triggers: [], ignore_budget: false
      }
    }));
    const notes = ["根据《" + lib.book + "》整理。"];
    if (bind) notes.push("这张卡有 " + use.length + " 个开场白，每个是一条世界线" + (index ? "，第一页是目录" + (jump ? "（装了酒馆助手可以直接点着跳转）" : "") : "") + "。每个开场白开头有一行看不见的标题注释，它是触发那条线专属设定的标记，改开场白时请留着。");
    if (persona) notes.push("这张卡的 {{user}} 是书里的人物，人设" + (lib.opts.personaInBook !== false ? "已放在世界书的「User 人设」条目里，可以直接改。" : "需要自己贴到 User 设定里。"));
    // 世界书的名字每张卡、每次改动都不一样：酒馆是按名字认世界书的，重名的话会悄悄沿用旧的那本
    const wname = [lib.book, c.name, only == null ? "" : c.greetings[only].label, (lib.id || "").slice(-4) + (lib.rev ? "-" + lib.rev : "")].filter(Boolean).join("·");
    const data = {
      name: c.name, description: c.description, personality: c.personality, scenario: c.scenario, first_mes: greet[0] || "", mes_example: c.mes_example || "",
      creator_notes: notes.join("\n"), system_prompt: "", post_history_instructions: "", tags: arr(c.tags), creator: "", character_version: "1.0", alternate_greetings: greet.slice(1),
      extensions: { talkativeness: "0.5", fav: false, world: wname, depth_prompt: { prompt: "", depth: 4, role: "system" }, regex_scripts: regex },
      group_only_greetings: [], character_book: { entries: bookEntries, name: wname }
    };
    // 和酒馆导出的卡一个样：V3 外壳，顶层再带一份旧字段，PNG 里 chara 和 ccv3 两块放同一份
    const card = {
      name: data.name, description: data.description, personality: data.personality, scenario: data.scenario, first_mes: data.first_mes, mes_example: data.mes_example,
      creatorcomment: data.creator_notes, avatar: "none", talkativeness: "0.5", fav: false, tags: data.tags, spec: "chara_card_v3", spec_version: "3.0", data, create_date: new Date().toISOString()
    };
    return {
      v2: card, v3: card,
      wb: JSON.stringify({ entries: Object.fromEntries(wi.map(e => [String(e.uid), e])) }, null, 2),
      stat: { blue: wi.filter(e => e.constant).length, green: wi.filter(e => !e.constant).length, bound: bind, index, jump, pages: greet.length }
    };
  }
  async function cardPng(lib, only) {
    const { v2, v3 } = build(lib, only);
    let base = null;
    try { const b = await kvGet(K_IMG + lib.id); if (b) base = new Uint8Array(await b.arrayBuffer()); } catch (e) { }
    if (!base) base = await placeholderPng(lib.card.name);
    return embedCard(base, v2, v3);
  }

  /* ───────── 卡库 ───────── */
  // 缩略图的临时网址按区域记着，重画那个区域时先收回旧的，不然越攒越多
  const urlBag = { lib: [], card: [] };
  const freeUrls = g => { for (const u of urlBag[g]) URL.revokeObjectURL(u); urlBag[g] = []; };
  async function thumb(img, id, name, g) {
    try {
      let b = await kvGet(K_IMG + id);
      if (!b) b = new Blob([await placeholderPng(name)], { type: "image/png" });
      const u = URL.createObjectURL(b); urlBag[g].push(u); img.src = u;
    } catch (e) { }
  }
  const writtenN = lib => lib.card.greetings.filter(g => str(g.text)).length;
  const FOLDS = {};          // 步骤的收起／展开：卡 id:第几步:状态 → 开没开
  function closeCard() { openTok++; $("csCard").hidden = true; $("csLib").hidden = false; $("csStyles").hidden = false; }
  async function drawLib() {
    const list = await cardList();
    const box = $("csLibList"); box.textContent = ""; freeUrls("lib");
    $("csLibCount").textContent = list.length ? list.length + " 张" : "";
    const say = t => { $("csLibMsg").textContent = t || ""; };
    if (!list.length) { box.append(el("p", "hint", "还没有卡，去“制卡”做一张。")); return; }
    for (const c of list) {
      const d = el("div", "item"), w = el("div", "cscard"), img = el("img"), bd = el("div", "bd");
      img.alt = ""; thumb(img, c.id, c.card.name, "lib"); img.onclick = () => openCard(c.id);
      const todo = arr(c.ideas).length;
      bd.append(el("div", "t", c.card.name), el("div", "src", "来源：《" + srcName(c.book) + "》"), el("div", "s", writtenN(c) + " 个开场白" + (todo ? " · " + todo + " 个点子待写" : "")));
      const row = el("div", "acts"), open = el("button", "small primary", "打开"), png = el("button", "small", "存 PNG"), js = el("button", "small", "存 JSON"), del = el("button", "small", "删除");
      open.onclick = () => openCard(c.id);
      const out = (b, fn) => async () => { b.disabled = true; try { const [n, dta] = await fn(); say(await fileOut("save", n, dta)); } catch (e) { say("没存成：" + errText(e)); } b.disabled = false; };
      png.onclick = out(png, async () => [safe(c.card.name) + "_角色卡.png", await cardPng(c, null)]);
      js.onclick = out(js, async () => [safe(c.card.name) + "_角色卡.json", JSON.stringify(build(c, null).v2, null, 2)]);
      del.onclick = async () => {
        if (busy === c.id) { say("这张卡正在写开场白，写完再删。"); return; }
        if (!await askSure("删除角色卡「" + c.card.name + "」？")) return;
        if (busy === c.id) { say("这张卡正在写开场白，写完再删。"); return; }
        del.disabled = true;
        await kvDel(K_CARD + c.id); await kvDel(K_IMG + c.id); await kvDel(K_MAT + c.id); if ($("csCard").dataset.id === c.id) closeCard(); drawLib();
      };
      row.append(open, png, js, del); w.append(img, bd); d.append(w, row); box.append(d);
    }
  }

  /* 卡的详情：换图、改字段、开场白（含点子工坊）、世界书、文风、导出 */
  let openTok = 0, busy = null;          // busy：正在用接口写开场白的那张卡，写的时候这张卡先锁住不让改
  async function openCard(id, keep, note) {    // keep：原地重画（切蓝绿灯、删条目之后），不跳回顶部，展开的条目保持展开
    const tok = ++openTok;
    const box = $("csCard");
    const [lib, styles] = await Promise.all([cardGet(id), styleList()]);     // 要用的东西先读齐，下面一口气画完
    if (tok !== openTok) return;                                             // 期间又点开了别的卡，这次作废
    if (!lib) { closeCard(); return; }
    if (!Array.isArray(lib.ideas)) lib.ideas = [];
    const y = window.scrollY, wasOpen = keep ? new Set([...box.querySelectorAll("details[data-k]")].filter(d => d.open).map(d => d.dataset.k)) : new Set();
    box.textContent = ""; box.hidden = false; box.dataset.id = id; freeUrls("card");
    $("csLib").hidden = true; $("csStyles").hidden = true;          // 打开一张卡时整页只看这张卡，点“返回”回到列表
    const warn = el("p", "note warn", ""); warn.hidden = true;
    const save = async () => {
      lib.rev = revNow();
      try { await cardPut(lib); warn.hidden = true; } catch (e) { warn.hidden = false; warn.textContent = "没存上：" + errText(e); }
      drawLib();
    };
    const redraw = async msg => { await save(); await openCard(id, true, msg); };
    const field = (label, val, rows, on, ph) => {
      const lb = el("label", null, label), t = rows ? el("textarea") : el("input");
      if (rows) t.rows = rows; else t.type = "text";
      t.value = val || ""; if (ph) t.placeholder = ph;
      t.onchange = () => { on(t.value); save(); };
      lb.append(t); return lb;
    };
    const head = el("div", "row"), h = el("h2", null, lib.card.name), close = el("button", "small", "‹ 返回");
    h.style.cssText = "flex:1;margin:0;min-width:0;overflow-wrap:anywhere"; close.style.flex = "0 0 auto"; close.onclick = () => { closeCard(); window.scrollTo(0, 0); }; head.append(close, h); box.append(head, warn);
    const srcLine = el("div", "src", "来源：《" + srcName(lib.book) + "》"), auto = el("span", "hint", "　改动自动保存"); srcLine.append(auto); box.append(srcLine);

    const top = el("div", "cscard"), img = el("img"), bd = el("div", "bd"); img.alt = "封面"; thumb(img, id, lib.card.name, "card");
    const pick = el("input"); pick.type = "file"; pick.accept = "image/*"; pick.hidden = true;
    const chg = el("button", "small", "换图"), clr = el("button", "small", "用默认图"), imsg = el("span", "hint", "");
    chg.onclick = () => pick.click();
    pick.onchange = async () => { const f = pick.files[0]; if (!f) return; try { await kvPut(K_IMG + id, new Blob([await coverPng(f)], { type: "image/png" })); thumb(img, id, lib.card.name, "card"); drawLib(); imsg.textContent = "图换好了。"; } catch (e) { imsg.textContent = "这张图用不了：" + errText(e); } pick.value = ""; };
    clr.onclick = async () => { await kvDel(K_IMG + id); thumb(img, id, lib.card.name, "card"); drawLib(); };
    const r0 = el("div", "row"); r0.append(chg, clr, pick);
    bd.append(field("名字", lib.card.name, 0, v => { lib.card.name = v.trim() || lib.card.name; }), r0, imsg); top.append(img, bd); box.append(top);
    // 制作步骤：竖着排 1234，每一步写清干什么、做到哪了，各有各的“复制提示词”，可以回头重做
    const stepSec = el("div", "steps"); box.append(stepSec);
    // 带 fold 的步骤点标题可以收起、展开；fold 是默认开（"open"）还是关（"shut"），自己点过的记住（重画不会弹回去）
    const mkStep = (no, title, state, desc, fold) => {
      const d = el("div", "step " + state), n = el("div", "no", state === "done" ? "✓" : String(no)), b = el("div", "bd"), c = el("div", "stepc");
      n.setAttribute("aria-hidden", "true");
      const label = title + (state === "now" ? "（现在做这步）" : state === "skip" ? "（没做）" : "");
      if (fold) {
        const key = id + ":" + no + ":" + state, t = el("button", "t stept", label);
        let open = key in FOLDS ? FOLDS[key] : fold === "open";
        const set = () => { t.setAttribute("aria-expanded", String(open)); c.hidden = !open; };
        t.onclick = () => { open = !open; FOLDS[key] = open; set(); }; set(); b.append(t);
      } else b.append(el("div", "t", label));
      if (desc) b.append(el("div", "s", desc));
      b.append(c); d.append(n, b); return { d, b: c };
    };

    const baseBox = el("details"), bsum = el("summary", null, "基础设定"); baseBox.dataset.k = "base";
    baseBox.append(bsum,
      field("角色描述（description）", lib.card.description, 8, v => { lib.card.description = v; }),
      field("性格 / 基调（personality）", lib.card.personality, 2, v => { lib.card.personality = v; }),
      field("常驻背景（scenario）", lib.card.scenario, 2, v => { lib.card.scenario = v; }),
      field("示例对话（mes_example）", lib.card.mes_example, 4, v => { lib.card.mes_example = v; }),
      field("标签（用逗号隔开）", arr(lib.card.tags).join("，"), 0, v => { lib.card.tags = v.split(/[,，、\s]+/).filter(Boolean).slice(0, 12); }));
    box.append(baseBox);
    if (lib.card.persona || lib.opts.role === "replace") {
      box.append(el("h2", null, "你的 User 人设" + (lib.opts.who ? "（" + lib.opts.who + "）" : "")));
      const pf = field("人设", lib.card.persona, 12, v => { lib.card.persona = v; });
      const pta = pf.querySelector("textarea"); pta.style.fontFamily = "ui-monospace, monospace"; pta.style.fontSize = "13px"; pta.spellcheck = false;
      const prow = el("div", "row fill"), cp = el("button", "primary small", "复制人设");
      cp.onclick = async () => { cp.textContent = (await copyText(pta.value || "")) ? "已复制" : "复制失败"; setTimeout(() => { cp.textContent = "复制人设"; }, 1500); };
      prow.append(cp);
      const pbl = el("label", "ckline"), pbx = el("input"); pbx.type = "checkbox"; pbx.checked = lib.opts.personaInBook !== false;
      pbx.onchange = () => { lib.opts.personaInBook = pbx.checked; save(); };
      pbl.append(pbx, el("span", null, "导出时放进世界书"));
      const rp = el("button", "small", "让 AI 重写（复制提示词）");
      rp.onclick = async () => { rp.textContent = (await copyText(manualPersonaPrompt(lib))) ? "已复制，回复粘到上面的框里" : "复制失败"; setTimeout(() => { rp.textContent = "让 AI 重写（复制提示词）"; }, 3000); };
      prow.append(rp);
      box.append(pf, prow, pbl);
      if (!Array.isArray(lib.history)) lib.history = [];
      box.append(el("h2", null, "原著经历（" + lib.history.length + " 段）"));
      box.append(el("p", "hint", "每个开场白可以选带到哪一段，偏离原著的线选“不带”。"));
      lib.history.forEach((h, k) => {
        const d = el("details"), m = el("summary", null, (k + 1) + " · " + h.stage); d.dataset.k = "h:" + k;
        const rm = el("button", "small", "删掉这一段");
        rm.onclick = async () => {
          if (!await askSure("删除「" + h.stage + "」这一段？")) return;
          rm.disabled = true; lib.history.splice(k, 1);
          for (const g of lib.card.greetings) if ((+g.until || 0) > k) g.until = (+g.until || 0) - 1;      // 后面的段往前挪一位，开场白选的“带到哪一段”跟着挪
          await redraw();
        };
        d.append(m, field("阶段名", h.stage, 0, v => { h.stage = v.trim().slice(0, 24) || h.stage; }), field("这一段发生了什么", h.content, 4, v => { h.content = v; }), rm);
        box.append(d);
      });
      const ah = el("button", "small", "＋ 加一段");
      ah.onclick = async () => { ah.disabled = true; lib.history.push({ stage: "新的一段", content: "" }); await redraw(); };
      const hrow = el("div", "row fill"); hrow.append(ah); box.append(hrow);
    }

    if (lib.opts.type === "single") {
      if (!Array.isArray(lib.rel)) lib.rel = [];
      box.append(el("h2", null, "关系阶段（" + lib.rel.length + " 段）"));
      lib.rel.forEach((r, k) => {
        const d = el("details"), m = el("summary", null, (k + 1) + " · " + r.stage); d.dataset.k = "r:" + k;
        const rm = el("button", "small", "删掉这一段");
        rm.onclick = async () => {
          if (!await askSure("删除关系阶段「" + r.stage + "」？")) return;
          rm.disabled = true; lib.rel.splice(k, 1);
          for (const g of lib.card.greetings) { const v = +g.rel || 0; g.rel = v === k + 1 ? 0 : v > k + 1 ? v - 1 : v; }      // 删掉的那段不再是谁的起点，后面的段往前挪一位
          await redraw();
        };
        d.append(m, field("阶段名", r.stage, 0, v => { r.stage = cleanLabel(v).slice(0, 12) || r.stage; }), field("走到这一段的条件", r.enter, 2, v => { r.enter = v.trim(); }),
          field("这一段会做到", r.can, 3, v => { r.can = v.trim(); }), field("这一段还不会", r.wont, 3, v => { r.wont = v.trim(); }), rm);
        box.append(d);
      });
      const ar = el("button", "small", "＋ 加一段"), rr = el("button", "small", "让 AI 写（复制提示词）"), rrow = el("div", "row fill");
      ar.onclick = async () => { ar.disabled = true; lib.rel.push({ stage: "新的一段", enter: "", can: "", wont: "" }); await redraw(); };
      rr.onclick = async () => { rr.textContent = (await copyText(manualRelPrompt(lib))) ? "已复制，回复粘到上面的框里" : "复制失败"; setTimeout(() => { rr.textContent = "让 AI 写（复制提示词）"; }, 3000); };
      rrow.append(ar, rr); box.append(rrow);
      if (lib.rel.length) {
        const rbl = el("label", "ckline"), rbx = el("input"); rbx.type = "checkbox"; rbx.checked = lib.opts.relInBook !== false;
        rbx.onchange = () => { lib.opts.relInBook = rbx.checked; save(); };
        rbl.append(rbx, el("span", null, "导出时放进世界书")); box.append(rbl);
      }
    }
    /* ── 开场白 ── */
    box.append(el("h2", null, "开场白（" + writtenN(lib) + " 个）"));
    if (!lib.card.greetings.some(g => g.kind !== "blank" && str(g.text))) box.append(el("p", "hint", "还没有写好的。"));
    lib.card.greetings.forEach((g, i) => {
      const d = el("details"), m = el("summary", null, (i + 1) + " · " + g.label + "（" + (KIND_SHORT[g.kind || ""] || "自写") + "）");
      d.dataset.k = "g:" + g.label;
      d.append(m);
      if (g.teaser) d.append(el("p", "hint", g.teaser));
      d.append(field("名字", g.label, 0, v => {
        let nv = cleanLabel(v) || g.label;
        while (lib.card.greetings.some((x, k) => k !== i && x.label === nv) || lib.ideas.some(x => x.label === nv)) nv += "·2";      // 名字不能重：它是切换世界线的标记
        for (const e of lib.entries) if (e.line === i && e.title.indexOf(g.label + "｜") === 0) e.title = nv + "｜" + e.title.slice(g.label.length + 1);
        g.label = nv;
      }));
      d.append(field("目录里的一句话", g.teaser, 0, v => { g.teaser = v.trim().slice(0, 60); }));
      if (arr(lib.history).length) {
        const ul = el("label", null, "原著经历带到哪一段"), us = el("select");
        add2(us, "0", "不带");
        lib.history.forEach((h, k) => add2(us, String(k + 1), "带到第 " + (k + 1) + " 段：" + h.stage));
        us.value = String(Math.min(lib.history.length, +g.until || 0));
        us.onchange = () => { g.until = +us.value; save(); };
        ul.append(us); d.append(ul);
      }
      if (arr(lib.rel).length) {
        const rl = el("label", null, "关系从哪一段开始"), rs = el("select");
        add2(rs, "0", "不指定");
        lib.rel.forEach((r, k) => add2(rs, String(k + 1), "第 " + (k + 1) + " 段：" + r.stage));
        rs.value = String(Math.min(lib.rel.length, +g.rel || 0));
        rs.onchange = () => { g.rel = +rs.value; save(); };
        rl.append(rs); d.append(rl);
      }
      if (g.note) d.append(el("p", "hint", (KIND[g.kind] || "设定") + "：" + g.note));
      d.append(field("正文", g.text, 10, v => { g.text = v; }));
      const n = lib.entries.filter(e => e.line === i).length;
      const row = el("div", "row"), rm = el("button", "small", "删掉这个开场白");
      rm.onclick = async () => {
        if (!await askSure("删除开场白「" + g.label + "」" + (n ? "和它专属的 " + n + " 条设定" : "") + "？")) return;
        rm.disabled = true;
        lib.card.greetings.splice(i, 1);
        lib.entries = lib.entries.filter(e => e.line !== i).map(e => (e.line != null && e.line > i) ? Object.assign(e, { line: e.line - 1 }) : e);
        await redraw();
      };
      row.append(el("span", "hint", "专属设定 " + n + " 条"), rm); d.append(row); box.append(d);
    });
    const gRow = el("div", "row fill"), addG = el("button", "small", "＋ 加空白开场");
    addG.onclick = async () => {
      addG.disabled = true;
      putGreeting(lib, { label: uniq("我写的开场", namesOf(lib)), kind: "", note: "", teaser: "", text: "" }); await redraw();
    };
    const ixl = el("label", "ckline"), ix = el("input"); ix.type = "checkbox"; ix.checked = lib.opts.index === true;
    ix.onchange = () => { lib.opts.index = ix.checked; save(); };
    ixl.append(ix, el("span", null, "导出时第一页放开场目录"));
    const jl = el("label", "ckline"), jx = el("input"); jx.type = "checkbox"; jx.checked = lib.opts.jump !== false;
    jx.onchange = () => { lib.opts.jump = jx.checked; save(); };
    jl.append(jx, el("span", null, "目录可点击跳转（需酒馆助手）"));
    gRow.append(addG); box.append(gRow, ixl, jl);

    /* ── 点子工坊：AI 想的、还没写的开场 ── */
    const wh = el("h2", null, "制作步骤"); stepSec.append(wh);
    const wmsg = el("p", "note", note || ""); wmsg.hidden = !note; wmsg.setAttribute("role", "status");
    const say = t => { wmsg.hidden = !t; wmsg.textContent = t || ""; };
    stepSec.append(wmsg);
    const pickedN = lib.ideas.filter(d0 => d0.picked !== false).length, realW = lib.card.greetings.filter(g => g.kind !== "blank" && str(g.text)).length;
    const st2 = lib.todoStyle ? "now" : lib.style ? "done" : "skip", st3 = lib.todoStyle ? "todo" : lib.ideas.length ? "now" : realW ? "done" : "todo";
    const s1 = mkStep(1, "定大纲", "done", "设定、世界书 " + lib.entries.length + " 条" + (lib.card.persona ? "、User 人设" : ""));
    const s2 = mkStep(2, "提炼文风", st2, lib.style ? "已带：" + sName(lib.style.name) : "", st2 === "now" ? "open" : "shut");
    const s3 = mkStep(3, "写开场白", st3, "写好 " + realW + " 个 · 待写 " + lib.ideas.length + " 个" + (lib.ideas.length ? "（勾了 " + pickedN + " 个）" : ""), st2 === "now" ? "shut" : "open");          // 粘贴框在哪一步，哪一步就开着
    const s4 = mkStep(4, "导出", (st2 !== "now" && st3 === "done") ? "now" : "todo", "");
    stepSec.append(s1.d, s2.d, s3.d, s4.d);
    const ib = el("div", "list"), cks = [];
    lib.ideas.forEach((d0, i) => {
      const r = el("div", "csidea"), ck = el("input"), bd2 = el("div", "bd"), ops = el("div", "ops"), ed = el("button", "small", "改"), rm = el("button", "small", "删");
      ck.type = "checkbox"; ck.checked = d0.picked !== false; ck.setAttribute("aria-label", "要写：" + d0.label); cks.push(ck);
      ck.onchange = () => { d0.picked = ck.checked; save(); };
      bd2.append(el("div", "t", d0.label + "（" + (KIND_SHORT[d0.kind] || "原著") + (d0.tone ? " · " + d0.tone : "") + "）"));
      if (d0.teaser) bd2.append(el("div", "tz", d0.teaser));
      if (d0.note) bd2.append(el("div", "tz", d0.note));
      if (d0.form) bd2.append(el("div", "tz", "写法：" + d0.form));
      rm.setAttribute("aria-label", "删掉点子：" + d0.label); ed.setAttribute("aria-label", "修改点子：" + d0.label); ed.setAttribute("aria-expanded", "false");
      rm.onclick = async () => { rm.disabled = true; lib.ideas.splice(i, 1); await redraw(); };
      const eb = el("div", "csline"); eb.hidden = true; eb.style.display = "none";
      ed.onclick = () => {
        const on = eb.hidden; eb.hidden = !on; eb.style.display = on ? "flex" : "none"; ed.setAttribute("aria-expanded", String(on)); ed.textContent = on ? "收起" : "改";
        if (!on || eb.childNodes.length) return;
        const mkIn = (lb, val, max) => { const l = el("label", null, lb), x = el("input"); x.type = "text"; x.value = val || ""; if (max) x.maxLength = max; l.append(x); eb.append(l); return x; };
        const iName = mkIn("名字", d0.label, 16);
        const lk = el("label", null, "类型"), iKind = el("select"); for (const k of Object.keys(KIND)) add2(iKind, k, KIND[k]); iKind.value = KIND[d0.kind] ? d0.kind : "canon"; lk.append(iKind); eb.append(lk);
        const iTease = mkIn("一句钩子", d0.teaser, 60);
        const ln2 = el("label", null, "写什么"), iNote = el("textarea"); iNote.rows = 4; iNote.value = d0.note || ""; ln2.append(iNote); eb.append(ln2);
        const iForm = mkIn("写法", d0.form, 40), iTone = mkIn("基调", d0.tone, 12);
        const sv = el("button", "small primary", "保存");
        sv.onclick = async () => {
          sv.disabled = true;
          const names = namesOf(lib); names.delete(d0.label);
          d0.label = uniq(cleanLabel(iName.value) || d0.label, names); d0.kind = iKind.value; d0.teaser = iTease.value.trim(); d0.note = iNote.value.trim(); d0.form = iForm.value.trim(); d0.tone = iTone.value.trim();
          await redraw();
        };
        eb.append(sv); iName.focus();
      };
      ops.append(ed, rm); r.append(ck, bd2, ops); ib.append(r, eb);
    });
    if (!lib.ideas.length) ib.append(el("p", "hint", "没有待写的点子。"));
    s3.b.append(ib);
    const picked = () => lib.ideas.filter(d0 => d0.picked !== false);
    const per = BATCH_N[lib.opts.len] || 4;
    const w1 = el("div", "row fill"), w2 = el("div", "row fill"), w3 = el("div", "row fill");
    const bWriteApi = el("button", "primary", "接口写勾选的"), bWriteCopy = el("button", null, "复制这步提示词");
    const bIdeaApi = el("button", "small", "接口再想 10 个"), bIdeaCopy = el("button", "small", "复制提示词再想");
    const bAll = el("button", "small", "全选 / 全不选"), bOwn = el("button", "small", "＋ 自己加点子");
    bAll.hidden = !lib.ideas.length; bWriteApi.hidden = !lib.ideas.length; bWriteCopy.hidden = !lib.ideas.length;
    // 第 2 步的按钮：选篇幅、复制提示词（做过了也能再来一次）、跳过
    const zs = el("select"); zs.setAttribute("aria-label", "文风写多长");
    add2(zs, "short", "短：约 1000–1500 token"); add2(zs, "mid", "中：约 3000 token"); add2(zs, "long", "长：约 6000 token");
    zs.value = STYLE_SIZE[lib.opts.styleSize] ? lib.opts.styleSize : "short"; zs.onchange = () => { lib.opts.styleSize = zs.value; save(); };
    const sr2 = el("div", "row fill"), b2 = el("button", lib.todoStyle ? "primary" : null, lib.style ? "复制提示词：重新提炼" : "复制这步提示词");
    b2.onclick = async () => { say((await copyText(manualStylePrompt(lib.book, true, lib.opts.styleSize))) ? "已复制，发给 AI，回复粘到下面。" : "复制失败。"); };
    sr2.append(b2);
    if (lib.todoStyle) { const sk = el("button", null, "跳过"); sk.onclick = async () => { sk.disabled = true; lib.todoStyle = false; await redraw("已跳过，想要时再回来提炼。"); }; sr2.append(sk); }
    s2.b.append(zs, sr2);
    const b4 = el("button", "small", "去导出"); b4.onclick = () => { const h2 = [...box.querySelectorAll("h2")].find(x => x.textContent === "导出"); if (h2) h2.scrollIntoView({ block: "start" }); };
    s4.b.append(b4);
    w1.append(bWriteApi, bWriteCopy); w2.append(bIdeaApi, bIdeaCopy); w3.append(bAll, bOwn);
    bAll.onclick = () => { const on = picked().length < lib.ideas.length; lib.ideas.forEach((d0, k) => { d0.picked = on; cks[k].checked = on; }); save(); };
    const needKey = () => { const p = prof(); if (!p || !p.api_base || !p.api_key || !p.model) { say(ERR.nokey || "先到“密钥”里填好模型接口。"); return false; } return true; };
    const getMat = async () => { let m = ""; try { m = await kvGet(K_MAT + id); } catch (e) { } return (typeof m === "string" && m) || matFromLib(lib); };
    const lock = on => { for (const c of box.children) if (c !== head && c !== stepSec) c.inert = on; for (const c of stepSec.children) if (c !== wmsg && c !== wh) c.inert = on; };
    bWriteApi.onclick = async () => {
      const ps = picked(); if (!ps.length) { say("先勾上要写的点子。"); return; }
      if (!needKey()) return;
      if (busy) { say("另一张卡还在写，等它写完。"); return; }
      busy = id; lock(true);
      let done = 0, err = null;
      try {
        const mat = await getMat();
        for (const ln of ps) {
          say("正在写 " + (done + 1) + " / " + ps.length + "：" + ln.label);
          const r = parseJson(await apiText(linePrompt(optsOf(lib), ln, lib.book, { description: lib.card.description }, mat, lib.style, headsOf(lib), lib.history, lib.rel), undefined, 0.9));
          if (!r || !str(r.greeting)) throw { code: "invalid_json" };
          // 中途要是去看了别的卡又回来，页面上已经是新读出来的那份：以库里最新的为准再加，免得互相盖掉
          const cur = tok === openTok ? lib : await cardGet(id); if (!cur) throw new Error("这张卡已经不在了。");
          cur.ideas = arr(cur.ideas); const k = cur.ideas.findIndex(x => x.label === ln.label); if (k >= 0) cur.ideas.splice(k, 1);
          addGreeting(cur, ln, r); cur.rev = revNow(); await cardPut(cur); done++;
        }
      } catch (e) { err = e; }
      busy = null; drawLib();
      if (box.dataset.id === id && !box.hidden) await openCard(id, true, err ? (done ? "写好了 " + done + " 个，" : "") + "后面的没成：" + errText(err) + " 再点一次接着写。" : "写好了 " + done + " 个开场白。");
    };
    bWriteCopy.onclick = async () => {
      const ps = lib.ideas.filter(d0 => d0.picked !== false); if (!ps.length) { say("先勾上要写的点子。"); return; }
      const batch = ps.slice(0, BATCH_N[lib.opts.len] || 3);
      say((await copyText(manualWritePrompt(lib, batch))) ? "已复制，这批写 " + batch.length + " 个：" + batch.map(x => x.label).join("、") + "。发给 AI，回复粘到下面。" + (ps.length > batch.length ? "还剩 " + (ps.length - batch.length) + " 个。" : "") : "复制失败。");
    };
    bIdeaApi.onclick = async () => {
      if (!needKey()) return;
      if (busy) { say("还在写，等它写完。"); return; }
      busy = id; lock(true); say("正在想 10 个新点子…");
      let msg = "";
      try {
        const r = parseJson(await apiText(ideasPrompt(optsOf(lib), lib.book, { description: lib.card.description }, await getMat(), 10, [...namesOf(lib)]), undefined, 0.9));
        const cur = tok === openTok ? lib : await cardGet(id); if (!cur) throw new Error("这张卡已经不在了。");
        cur.ideas = arr(cur.ideas);
        const got = normIdeas(r && r.ideas, namesOf(cur), false); if (!got.length) throw { code: "invalid_json" };
        cur.ideas.push(...got); cur.rev = revNow(); await cardPut(cur);
        msg = "新点子 " + got.length + " 个。";
      } catch (e) { msg = "没想成：" + errText(e); }
      busy = null; drawLib();
      if (box.dataset.id === id && !box.hidden) await openCard(id, true, msg);
    };
    bIdeaCopy.onclick = async () => { say((await copyText(manualIdeasPrompt(lib, 10))) ? "已复制，发给 AI，回复粘到下面。" : "复制失败。"); };
    const ownBox = el("div", "csline"); ownBox.hidden = true; ownBox.style.display = "none";
    const on = el("input"); on.type = "text"; on.maxLength = 16; on.placeholder = "名字"; on.setAttribute("aria-label", "点子的名字");
    const ok2 = el("select"); ok2.setAttribute("aria-label", "类型"); for (const k of Object.keys(KIND)) add2(ok2, k, KIND[k]);
    const ot = el("textarea"); ot.rows = 2; ot.placeholder = KIND_HINT.canon; ot.setAttribute("aria-label", "说明");
    ok2.onchange = () => { ot.placeholder = KIND_HINT[ok2.value]; };
    const oadd = el("button", "small primary", "加进点子里");
    oadd.onclick = async () => {
      oadd.disabled = true;
      lib.ideas.unshift({ label: uniq(cleanLabel(on.value) || "我的开场", namesOf(lib)), teaser: "", kind: ok2.value, note: ot.value.trim(), picked: true }); await redraw();
    };
    ownBox.append(on, ok2, ot, oadd);
    bOwn.onclick = () => { const show = ownBox.hidden; ownBox.hidden = !show; ownBox.style.display = show ? "flex" : "none"; if (show) on.focus(); };
    const pl = el("label", null, "AI 的回复"), pt = el("textarea"), pb = el("button", "primary small", "收进卡里");
    pt.rows = 4; pt.placeholder = "文风、开场白、点子、人设都认，整段粘贴"; pl.append(pt);
    pb.onclick = async () => {
      const raw = pt.value; if (!raw.trim()) { say("先把 AI 的回复粘进来。"); return; }
      try {
        const msgs = [];
        const takeStyle = async src => {
          const ps = pickStyle(src); if (ps.text.length < 100) return false;
          lib.style = { name: styleName(ps.name, lib.book), text: ps.text }; lib.todoStyle = false;
          await styleUpsert(lib.style.name, lib.book, ps.text); msgs.push("文风「" + lib.style.name + "」已收下。"); return true;
        };
        let gotStyle = /<writing_style|<usage>|<voice>/.test(raw) ? await takeStyle(raw) : false;
        let v = null; try { v = parseLoose(raw); } catch (e) { if (!gotStyle) throw e; }
        let n = 0, ideas = [];
        if (v) {
          if (!gotStyle && str(v.writing_style)) gotStyle = await takeStyle(str(v.writing_style));
          if (v.user_persona && personaText(v.user_persona)) { lib.card.persona = personaText(v.user_persona); msgs.push("人设已更新。"); gotStyle = true; }
          const hs = normHistory(v.user_history);
          if (hs.length) { lib.history = hs; for (const g of lib.card.greetings) g.until = Math.min(hs.length, +g.until || 0); msgs.push("原著经历 " + hs.length + " 段已收下。"); gotStyle = true; }
          const rs = lib.opts.type === "single" ? normRel(v.relationship) : [];
          if (rs.length) { lib.rel = rs; for (const g of lib.card.greetings) g.rel = Math.min(rs.length, +g.rel || 0); msgs.push("关系阶段 " + rs.length + " 段已收下。"); gotStyle = true; }
          const es = normEnc(v.encounters);
          if (es.length) {
            for (const x of es) { const old = lib.entries.find(e => e.line == null && e.title === x.title); if (old) { old.keys = x.keys; old.content = x.content; } else lib.entries.push({ title: x.title, keys: x.keys, content: x.content, blue: false, line: null }); }
            msgs.push("偶遇条目 " + es.length + " 条已收下。"); gotStyle = true;
          }
          n = takeLines(lib, v);
          ideas = normIdeas(v.ideas, namesOf(lib), false); lib.ideas.push(...ideas);
        }
        if (!gotStyle && !n && !ideas.length) throw new Error("没认出开场白、点子或文风，让 AI 按格式重发一次。");
        if (n) msgs.push("收下了 " + n + " 个开场白。");
        if (ideas.length) msgs.push("新点子 " + ideas.length + " 个。");
        const nx = nextStep(lib);
        if (nx) msgs.push((await copyText(nx.text)) ? nx.say : "接着点“复制这步提示词”。");
        else if (lib.ideas.length) msgs.push("还有 " + lib.ideas.length + " 个点子没勾。");
        else if (n) msgs.push("都写完了，可以导出。");
        await redraw(msgs.join(""));
        if (gotStyle) { drawStyles(); drawStyleSelect(); }
      } catch (e) { say(errText(e)); }
    };
    // AI 的回复粘在正在做的那一步里：第 2 步在做就放第 2 步，否则放第 3 步（写开场白的按钮下面）
    if (st2 === "now") { s2.b.append(pl, pb); s3.b.append(w1, w2, w3, ownBox); }
    else s3.b.append(w1, pl, pb, w2, w3, ownBox);

    /* ── 世界书 ── */
    const st = build(lib, null).stat;
    box.append(el("h2", null, "世界书（" + lib.entries.length + " 条）"));
    const lampHint = el("p", "hint"); lampHint.append(el("i", "lamp b"), document.createTextNode("每轮都发　"), el("i", "lamp g"), document.createTextNode("提到触发词才发" + (st.bound ? "　〔〕只在那个开场白下生效" : ""))); box.append(lampHint);
    if (lib.opts.type !== "single") {
      const er = el("button", "small", "让 AI 补偶遇条目（复制提示词）"), erow = el("div", "row fill");
      er.onclick = async () => { er.textContent = (await copyText(manualRelPrompt(lib))) ? "已复制，回复粘到上面的框里" : "复制失败"; setTimeout(() => { er.textContent = "让 AI 补偶遇条目（复制提示词）"; }, 3000); };
      erow.append(er); box.append(erow);
    }
    const eb = el("div", "list");
    lib.entries.forEach((e, i) => {
      const d = el("details"), m = el("summary");
      d.dataset.k = "e:" + e.title;
      const lamp = el("i", "lamp " + ((e.line == null && (e.blue || !arr(e.keys).length)) ? "b" : "g"));
      m.append(lamp, document.createTextNode((e.line != null ? "〔" + ((lib.card.greetings[e.line] || {}).label || "?") + "〕" : "") + e.title.replace(/^.*?｜(?=此刻|改动|这条线)/, "")));
      d.append(m);
      if (e.line == null) {
        const tg = el("button", "small", e.blue ? "现在是蓝灯：改成绿灯" : "现在是绿灯：改成蓝灯");
        tg.onclick = async () => { tg.disabled = true; e.blue = !e.blue; await redraw(); };
        d.append(tg, field("触发词（用逗号隔开）", arr(e.keys).join("，"), 0, v => { e.keys = v.split(/[,，、]+/).map(x => x.trim()).filter(Boolean); }));
      } else {
        const sel = el("select"); sel.setAttribute("aria-label", "绑在哪个开场白上");
        lib.card.greetings.forEach((g, k) => add2(sel, String(k), "绑在开场白：" + g.label));
        add2(sel, "", "不绑了，变成普通条目");
        sel.value = String(e.line);
        sel.onchange = async () => { e.line = sel.value === "" ? null : +sel.value; if (e.line == null) { e.blue = true; e.keys = []; } await redraw(); };
        d.append(sel);
      }
      d.append(field("内容", e.content, 5, v => { e.content = v; }));
      const rm = el("button", "small", "删掉这条");
      rm.onclick = async () => { if (!await askSure("删除设定「" + e.title + "」？")) return; rm.disabled = true; lib.entries.splice(i, 1); await redraw(); };
      d.append(rm); eb.append(d);
    });
    box.append(eb);

    const sl = el("label", null, "文风"), ss = el("select");
    add2(ss, "", "不带文风"); if (lib.style) add2(ss, "keep", "现在带的：" + sName(lib.style.name));
    for (const s of styles) add2(ss, s.id, "文风库：" + (sName(s.name) || "未命名"));
    ss.value = lib.style ? "keep" : "";
    ss.onchange = async () => { if (ss.value === "") lib.style = null; else if (ss.value !== "keep") { const s = styles.find(x => x.id === ss.value); if (s) { lib.style = { name: sName(s.name) || "未命名", text: s.text }; lib.todoStyle = false; } } await redraw(); };
    sl.append(ss); box.append(sl);

    /* ── 导出 ── */
    box.append(el("h2", null, "导出"));
    const wn = writtenN(lib), realN = lib.card.greetings.filter(g => g.kind !== "blank" && str(g.text)).length;
    if (lib.ideas.length) box.append(el("p", "note warn", "还有 " + lib.ideas.length + " 个点子没写，不会进卡里。"));
    const ol = el("label", null, "导出范围"), os = el("select");
    add2(os, "", "整张卡（" + wn + " 个开场白）");
    if (wn > 1) lib.card.greetings.forEach((g, k) => { if (str(g.text)) add2(os, String(k), "只要「" + g.label + "」"); });
    ol.append(os); box.append(ol);
    const only = () => os.value === "" ? null : +os.value;
    const tail = () => only() == null ? "" : "_" + safe(lib.card.greetings[only()].label);
    const msg = el("p", "hint", "");
    const mk = (label, cls, act, fn) => { const b = el("button", cls, label); b.onclick = async () => { b.disabled = true; try { const [n, dta] = await fn(); msg.textContent = (await fileOut(act, n, dta)) || ""; } catch (e) { msg.textContent = "没成：" + errText(e); } b.disabled = false; }; return b; };
    const pngOut = async () => [safe(lib.card.name) + tail() + "_角色卡.png", await cardPng(lib, only())];
    const jsonOut = async () => [safe(lib.card.name) + tail() + "_角色卡.json", JSON.stringify(build(lib, only()).v2, null, 2)];
    const wbOut = async () => [safe(lib.book) + tail() + "_世界书.json", build(lib, only()).wb];
    const r1 = el("div", "row fill"), r2 = el("div", "row fill"), r3 = el("div", "row fill");
    r1.append(mk("存 PNG 卡", "primary", "save", pngOut), mk("发送 PNG 卡", null, "share", pngOut));
    r2.append(mk("存 JSON 卡", null, "save", jsonOut), mk("发送 JSON 卡", null, "share", jsonOut));
    r3.append(mk("存世界书", null, "save", wbOut), mk("发送世界书", null, "share", wbOut));
    box.append(r1, r2, r3, msg);
    box.append(el("p", "hint", "导入酒馆时一并导入世界书；改动后重新导出。"));
    if (busy === id) { lock(true); say(note || "接口正在写，写完自动刷新。"); }
    if (keep) { for (const d of box.querySelectorAll("details[data-k]")) if (wasOpen.has(d.dataset.k)) d.open = true; window.scrollTo(0, y); }
    else if (note) stepSec.scrollIntoView({ block: "start" });
    else box.scrollIntoView({ block: "start" });
  }
  function add2(sel, v, t) { const o = el("option", null, t); o.value = v; sel.append(o); }

  /* ───────── 文风库 ───────── */
  let styleEdit = null;          // 正在编辑的那份文风：{ s, orig, apply }。列表重画、切到查看、收起时先把框里的字存下来
  async function flushStyle() {
    const e = styleEdit; styleEdit = null; if (!e) return null;
    try {
      const cur = (await styleList()).find(x => x.id === e.s.id);
      if (!cur || cur.text !== e.orig) return null;          // 这份已经被删掉，或者被新提炼的内容换过了，就不拿旧框里的字去盖
      e.apply(); await stylePut(e.s); return e.s.id;
    } catch (err) { return null; }
  }
  async function drawStyles(editId) {
    const kept = await flushStyle(); if (editId === undefined && kept) editId = kept;          // 后台重画时编辑框接着开着
    const list = await styleList();
    const box = $("csStyleList"); box.textContent = "";
    $("csStyleCount").textContent = list.length ? list.length + " 个" : "";
    if (!list.length) { box.append(el("p", "hint", "还没有文风。")); return; }
    for (const s of list) {
      const nm = sName(s.name) || "未命名";
      if (nm !== s.name) { s.name = nm; stylePut(s).catch(() => { }); }          // 老版本把书名拼在名字后面，顺手改回只留名字
      const d = el("div", "item"), row = el("div", "acts"), pane = el("div");
      const cp = el("button", "small primary", "复制"), vw = el("button", "small", "查看"), ed = el("button", "small", "编辑"), del = el("button", "small", "删除");
      pane.hidden = true; pane.style.cssText = "display:none;flex-direction:column;gap:8px";
      let mode = "";
      const showPane = async m => {
        if (mode === "edit") { await flushStyle(); drawStyleSelect(); t.textContent = sName(s.name) || "未命名"; src.textContent = s.book ? "来源：《" + srcName(s.book) + "》" : "来源：自己写的"; }
        mode = mode === m ? "" : m; pane.textContent = ""; pane.hidden = !mode; pane.style.display = mode ? "flex" : "none";
        vw.textContent = mode === "view" ? "收起" : "查看"; vw.setAttribute("aria-expanded", String(mode === "view"));
        ed.textContent = mode === "edit" ? "收起" : "编辑"; ed.setAttribute("aria-expanded", String(mode === "edit"));
        if (mode === "view") pane.append(el("pre", "sview", s.text || "（空的）"));
        if (mode === "edit") {
          const ln = el("label", null, "名字"), name = el("input"), lb = el("label", null, "来源（书名）"), book = el("input"), ta = el("textarea"), sv = el("button", "small primary", "保存");
          name.type = "text"; name.value = nm; name.maxLength = 30; ln.append(name);
          book.type = "text"; book.value = srcName(s.book); book.maxLength = 60; lb.append(book);
          ta.rows = 12; ta.value = s.text || ""; ta.setAttribute("aria-label", "文风内容");
          const apply = () => { s.name = sName(name.value) || nm; s.book = srcName(book.value); s.text = ta.value; };
          const orig = s.text;
          styleEdit = { s, orig, apply };
          sv.onclick = async () => {
            sv.disabled = true; styleEdit = null; apply();
            try { await stylePut(s); } catch (e) { sv.disabled = false; styleEdit = { s, orig, apply }; $("csStyleMsg").textContent = "没存上：" + errText(e); return; }
            await drawStyles(null); drawStyleSelect();
          };
          pane.append(ln, lb, ta, sv);
        }
      };
      vw.onclick = () => showPane("view"); ed.onclick = () => showPane("edit");
      cp.onclick = async () => { if (styleEdit && styleEdit.s === s) styleEdit.apply(); cp.textContent = (await copyText(styleBlock(s))) ? "已复制" : "复制失败"; setTimeout(() => { cp.textContent = "复制"; }, 1500); };
      del.onclick = async () => { if (!await askSure("删除文风「" + nm + "」？")) return; del.disabled = true; if (styleEdit && styleEdit.s === s) styleEdit = null; await kvDel(K_STYLE + s.id); drawStyles(); drawStyleSelect(); };
      row.append(cp, vw, ed, del);
      const t = el("div", "t", nm), src = el("div", "src", s.book ? "来源：《" + srcName(s.book) + "》" : "来源：自己写的");
      d.append(t, src, row, pane); box.append(d);
      if (editId && s.id === editId) showPane("edit");
    }
  }
  const curBook = () => BOOKS.find(b => b.id === $("cardBook").value) || null;
  const bookName = () => str($("cardName").value) || (curBook() || {}).name || "未命名";

  /* ───────── 接线 ───────── */
  function init() {
    for (const b of $("csMode").children) b.onclick = () => { form.mode = b.dataset.v; saveForm(); drawForm(); };
    $("csType").onchange = () => { form.type = $("csType").value; saveForm(); drawForm(); };
    $("csRole").onchange = () => { form.role = $("csRole").value; saveForm(); drawForm(); };
    $("csWho").oninput = () => { form.who = $("csWho").value; saveForm(); drawForm(); };
    $("csStyle").onchange = () => { form.style = $("csStyle").value; saveForm(); };
    $("csAiN").onchange = () => { form.aiN = Math.max(0, Math.min(20, Math.round(+$("csAiN").value) || 0)); saveForm(); drawForm(); info(); };
    $("csAiHow").onchange = () => { form.aiHow = $("csAiHow").value; saveForm(); info(); };
    $("csFocus").oninput = () => { form.focus = $("csFocus").value; saveForm(); };
    $("csLen").onchange = () => { form.len = $("csLen").value; saveForm(); };
    $("csStyleSize").onchange = () => { form.styleSize = $("csStyleSize").value; $("csStyleSize2").value = form.styleSize; saveForm(); };
    $("csStyleSize2").onchange = () => { form.styleSize = $("csStyleSize2").value; $("csStyleSize").value = form.styleSize; saveForm(); };
    $("csBlank").onchange = () => { form.blank = $("csBlank").checked; saveForm(); drawForm(); };
    $("csIndex").onchange = () => { form.index = $("csIndex").checked; saveForm(); };
    $("cardChar").addEventListener("input", drawForm);
    $("cardBook").addEventListener("change", drawForm);
    $("csLineAdd").onclick = () => { if (form.lines.length >= 10) return; form.lines.push({ label: "", kind: "canon", note: "" }); saveForm(); drawLines(); drawForm(); info(); };

    const manualMsg = t => { $("csManualMsg").textContent = t; };
    const doCopy = async full => {
      const o = readForm(), bad = checkForm(o); if (bad) { manualMsg(bad); return; }
      if (!curBook()) { manualMsg("先从书架选一本书。"); return; }
      let text = "";
      if (full) { try { text = await bookText(curBook().id); } catch (e) { } if (!text) { manualMsg("这本书读不出来。"); return; } }
      const p = manualPrompt(o, bookName(), text);
      manualMsg((await copyText(p)) ? "已复制，" + (full ? "" : "连同这本书的 TXT ") + "发给 AI。" : "复制失败。");
    };
    $("csCopy").onclick = () => doCopy(false);
    $("csCopyFull").onclick = () => doCopy(true);
    $("csParse").onclick = async () => {
      const o = readForm(), raw = $("csPaste").value;
      const bad = checkForm(o); if (bad) { manualMsg(bad); return; }
      if (!raw.trim()) { manualMsg("先把 AI 的回复粘进来。"); return; }
      try {
        const { lib, styleText, added } = parseManual(raw, o, bookName(), curBook());
        if (!styleText && o.style && o.style !== "auto") { const s = (await styleList()).find(x => x.id === o.style); if (s) lib.style = { name: sName(s.name) || "未命名", text: s.text }; }
        await cardPut(lib);
        if (S.coverFile) { try { await kvPut(K_IMG + lib.id, new Blob([await coverPng(S.coverFile)], { type: "image/png" })); } catch (e) { } }
        if (styleText) await styleUpsert(lib.style.name, lib.book, styleText);
        $("csPaste").value = "";
        const n = lib.ideas.length;
        const nx = nextStep(lib), copied = nx ? await copyText(nx.text) : false;
        manualMsg("「" + lib.card.name + "」已存进卡库。");
        await drawLib(); await drawStyles(); await drawStyleSelect();
        if (typeof show === "function") show("lib");          // 后面几步在卡库里这张卡上接着做
        openCard(lib.id, false, "第 1 步好了。" + (nx ? (copied ? nx.say : "接着点“复制这步提示词”。") : n ? "接着做第 3 步：勾点子，让 AI 写成正文。" : ""));
      } catch (e) { manualMsg(errText(e)); }
    };

    const styleMsg = t => { $("csStyleMsg").textContent = t; };
    const fold = (box, on) => { box.hidden = !on; box.style.display = on ? "flex" : "none"; };
    const styleBook = () => BOOKS.find(b => b.id === $("csStyleBook").value) || null;
    $("csStyleAdd").onclick = () => { const on = $("csStyleNewBox").hidden; fold($("csStyleNewBox"), on); if (!on) fold($("csStyleManualBox"), false); $("csStyleAdd").setAttribute("aria-expanded", String(on)); styleMsg(""); };
    const closeNew = () => { fold($("csStyleNewBox"), false); fold($("csStyleManualBox"), false); $("csStyleAdd").setAttribute("aria-expanded", "false"); };
    $("csStyleNew").onclick = async () => { const id = newId("s"); await stylePut({ id, created: Date.now(), name: "新文风", book: "", text: "" }); closeNew(); styleMsg(""); await drawStyles(id); drawStyleSelect(); };
    $("csStyleManual").onclick = async () => {
      const b = styleBook(); if (!b) { styleMsg("先选一本书。"); return; }
      const ok = await copyText(manualStylePrompt(srcName(b.name), false, form.styleSize));
      fold($("csStyleManualBox"), true);
      styleMsg(ok ? "已复制，连同这本书的 TXT 发给 AI，回复粘到上面。" : "复制失败。");
    };
    $("csStyleSave").onclick = async () => {
      const raw = $("csStylePaste").value.trim(); if (!raw) { styleMsg("先把 AI 的回复粘进来。"); return; }
      const b = styleBook(), bn = b ? srcName(b.name) : "";
      const ps = pickStyle(raw); const text = ps.text || raw;
      await styleUpsert(styleName(ps.name, bn), bn, text);
      $("csStylePaste").value = ""; closeNew();
      styleMsg("已存进文风库。"); await drawStyles(); drawStyleSelect();
    };
    $("csStyleApi").onclick = async () => {
      const b = styleBook(); if (!b) { styleMsg("先选一本书。"); return; }
      const p = prof(); if (!p || !p.api_base || !p.api_key || !p.model) { styleMsg(ERR.nokey || "先到“密钥”里填好模型接口。"); return; }
      const btn = $("csStyleApi"), bn = srcName(b.name); btn.disabled = true; styleMsg("正在提炼…");
      try {
        const text = String(await bookText(b.id) || ""); if (text.length < 2000) throw new Error("这本书太短了。");
        const ex = [0.05, 0.25, 0.5, 0.7, 0.9].map(f => { const a = Math.floor(text.length * f); const nl = text.indexOf("\n", a); return text.slice(nl > 0 ? nl : a, (nl > 0 ? nl : a) + 2200); });
        const ps = pickStyle(await apiText(stylePrompt(bn, ex, form.styleSize), undefined, 0.7));
        if (ps.text.length < 200) throw new Error("模型没给出像样的内容，再试一次。");
        await styleUpsert(styleName(ps.name, bn), bn, ps.text);
        closeNew(); styleMsg("已存进文风库。"); await drawStyles(); drawStyleSelect();
      } catch (e) { styleMsg("没提炼成：" + errText(e)); }
      btn.disabled = false;
    };

    $("csStyleManualBox").style.display = "none";
    drawLines(); drawForm(); drawStyleSelect(); drawLib(); drawStyles();
  }

  window.CS = { readForm, checkForm, calls, finishApi, openCard, closeCard, manualRelPrompt, build, parseManual, parseLoose, takeLines, manualPrompt, manualWritePrompt, manualIdeasPrompt, basePrompt, ideasPrompt, linePrompt, stylePrompt, drawLib, drawStyles, refresh: () => { drawForm(); } };
  try { init(); } catch (e) { console.error(e); }
})();
