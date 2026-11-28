/* 制卡：问卷（卡的类型、你演谁、每个开场白一条世界线）、接口/手动两种做法、卡库、文风库。
   用到 index.html 里的全局：$, el, db, txRW, reqP, parseJson, fileOut, safe, embedCard, coverPng, placeholderPng,
   bookText, BOOKS, S, prof, ERR, apiText */
(() => {
  "use strict";

  /* ───────── 存储：卡和文风都放在 text 库里，用前缀区分 ───────── */
  const K_CARD = "card::", K_IMG = "cardimg::", K_STYLE = "style::";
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
    const old = (await styleList()).find(x => x.name === name && x.book === book);
    await stylePut(old ? Object.assign(old, { text, created: Date.now() }) : { id: newId("s"), created: Date.now(), name, book, text });
  }

  // 模型有时把一段话回成对象或数组（比如把「两部分」拆成两个键），摊平成文字，别存成 [object Object]
  const flat = v => v == null ? "" : typeof v === "string" ? v : Array.isArray(v) ? v.map(flat).filter(Boolean).join("\n") : typeof v === "object" ? Object.keys(v).map(k => { const t = flat(v[k]); return t ? (/^\d+$/.test(k) ? t : k + "：" + t) : ""; }).filter(Boolean).join("\n") : String(v);
  const str = v => flat(v).trim();
  const errText = e => (e && (ERR[e.code] || e.message)) || (e && e.code === "invalid_json" ? "模型回的格式不对，再试一次。" : e && e.code === "empty_completion" ? "模型没回内容，再试一次。" : String(e));
  const cleanLabel = v => str(v).replace(/[〔〕「」『』《》"“”\n\r]/g, "").trim().slice(0, 16);
  const arr = v => Array.isArray(v) ? v : [];
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { }
    try {
      const ta = document.createElement("textarea"); ta.value = text; ta.style.cssText = "position:fixed;left:-9999px;top:0";
      document.body.append(ta); ta.select(); const ok = document.execCommand("copy"); ta.remove(); return ok;
    } catch (e) { return false; }
  }

  /* ───────── 问卷 ───────── */
  const KIND = { canon: "原著里的某个时间点", "if": "IF 线：从某一点岔开", au: "平行世界：人不变，换个世界" };
  const KIND_HINT = {
    canon: "哪个时间点？比如：故事开头／第 30 章两人刚重逢／大结局之后一年。留空就是故事开头。",
    "if": "如果什么？比如：如果那天她没有上那趟车。",
    au: "换成什么世界？比如：现代大学，没有超能力，其余关系不变。"
  };
  let form = { mode: "api", type: "single", role: "oc", who: "", style: "", lines: [{ label: "原著开头", kind: "canon", note: "" }] };
  try { const f = JSON.parse(localStorage.getItem("sf:cs:form") || "null"); if (f && Array.isArray(f.lines) && f.lines.length) form = Object.assign(form, f); } catch (e) { }
  const saveForm = () => { try { localStorage.setItem("sf:cs:form", JSON.stringify(form)); } catch (e) { } };

  function drawLines() {
    const box = $("csLines"); box.textContent = "";
    form.lines.forEach((ln, i) => {
      const d = el("div", "csline");
      const r1 = el("div", "row fill");
      const name = el("input"); name.type = "text"; name.value = ln.label; name.maxLength = 16; name.placeholder = "起个名字，比如：初遇"; name.style.flex = "1";
      name.setAttribute("aria-label", "第 " + (i + 1) + " 个开场白的名字");
      name.oninput = () => { ln.label = name.value; saveForm(); };
      const del = el("button", "small", "删掉"); del.disabled = form.lines.length < 2; del.style.flex = "0 0 auto";
      del.onclick = () => { form.lines.splice(i, 1); saveForm(); drawLines(); };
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
    add("auto", "顺便提炼这本书的文风，带进卡里");
    for (const s of list) add(s.id, "文风库：" + s.name);
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : "";
    form.style = sel.value;
  }
  function drawForm() {
    for (const b of $("csMode").children) b.setAttribute("aria-checked", String(b.dataset.v === form.mode));
    $("csType").value = form.type; $("csRole").value = form.role; $("csWho").value = form.who;
    $("csWhoBox").hidden = form.role !== "replace";
    $("csApiBox").hidden = form.mode !== "api"; $("csApiBox").style.display = form.mode === "api" ? "flex" : "none";
    $("csManualBox").hidden = form.mode !== "manual"; $("csManualBox").style.display = form.mode === "manual" ? "flex" : "none";
    const cc = $("cardChar"); if (cc && cc.parentElement) cc.parentElement.hidden = form.type !== "single";
    const warn = checkForm(readForm()); $("csWarn").hidden = !warn; $("csWarn").textContent = warn || "";
    const b = BOOKS.find(x => x.id === $("cardBook").value);
    $("csCopyFull").hidden = !(b && b.chars <= 60000);
  }
  function readForm() {
    const used = new Set();
    const lines = form.lines.map((l, i) => {
      let label = str(l.label).replace(/[〔〕\n]/g, "") || ("开场" + (i + 1));
      while (used.has(label)) label += "·" + (i + 1);
      used.add(label);
      return { label, kind: KIND[l.kind] ? l.kind : "canon", note: str(l.note) };
    });
    return { mode: form.mode, type: form.type, role: form.role, who: str(form.who), style: form.style, lines, char: str(($("cardChar") || {}).value) };
  }
  function checkForm(o) {
    if (o.role === "replace" && !o.who) return "选了“顶替书里的一个人”，要写上顶替谁。";
    if (o.type === "single" && o.role === "replace" && !o.char) return "单人卡又要顶替书里的人时，请在上面“做成角色卡的角色”里写清 AI 演谁（不能和你顶替的是同一个人）。想让 AI 演所有人，就把卡的类型改成世界卡。";
    if (o.type === "single" && o.role === "replace" && o.char === o.who) return "单人卡里 AI 演的角色和你要顶替的是同一个人。要么换一个角色给 AI 演，要么把卡的类型改成世界卡。";
    return "";
  }

  /* ───────── 提示词 ───────── */
  const HUMAN = `写法要求（这一段最重要）。写出来要像一个有手感的真人作者，读的人不该觉得是机器写的：
1. 每一句都要给出新东西：新的动作、新的信息、情绪的变化。一个意思说过了就不换个说法再说，也不在段尾总结或升华。
2. 不用「不是A，而是B」「不是……是……」这类句式制造转折，直接写它是什么。
3. 不把动作拆成流水账（走过去、站定、停了几秒、伸出手）。一个动作一句话带过，笔墨留给只有这个场面才有的细节。
4. 句子有长有短。该连着说的用逗号和连词连起来，不要满篇短句加句号，也不要一句话占一段。
5. 比喻少而准，没有画面就不用。不用水面、湖、镜子、冰、深渊、潮水、羽毛、刀这类到处都能套的喻体；同一个比喻全文只出现一次。
6. 对话像人说话：一句里把话说完，可以有口头禅、废话、打岔、答非所问和没说出口的意思。不写一问一答、每句只有两三个字的接龙。
7. 情绪落在行为、细节和选择上，不贴「复杂的情绪」「难以言说」「莫名」这类标签，也不替读者解释每个情绪的来由。人可以直白，可以失态，可以绕回同一句话，这比克制的漂亮话更像真人。
8. 下面这些不要出现：声音很稳、手很稳、眼神很稳、仿佛、似乎在诉说、一丝、某种、不易察觉、空气凝固、时间静止、嘴角勾起、眸子、心湖、指节泛白；用破折号强调；用省略号卖关子。
9. 细节要具体到这个人、这个地方才有：他的口头禅、屋里一件旧东西、当地的吃食、他改不掉的小毛病。放在谁身上都成立的描写删掉。
10. 前后一致：谁手里拿着什么、人在哪儿、是白天还是夜里，写了就别忘；数字要数对。
11. 人设用平实的陈述句写事实和具体习惯，不堆形容词，不写「外表……内心……」「既……又……」这种套路对照。`;

  const STYLE_SPEC = `提炼这本书的文风，写成一份给写手照着写的说明，600 到 900 字。只写「怎么写」，不写剧情和人物。分成下面几块，每块两到四句，要具体到能照着做，不要写「文笔细腻」「画面感强」这种放在哪本书上都对的话：
- 整体气质：读起来是什么口吻，离人物有多近，叙述者有没有自己的态度。
- 句子与节奏：长句短句怎么搭配，喜欢在哪里断句和换段；快的地方怎么快，慢的地方怎么慢。
- 用词：偏口语还是书面，有没有方言、网络话、行话、古风词；爱用哪一类动词和形容词，避开哪一类。
- 对话：人物说话多不多，带不带「他说」这样的提示语，潜台词、吵架、玩笑分别怎么写。
- 描写：一个场面先写什么后写什么，爱用哪些感官，比喻多不多、从哪儿取材。
- 情绪：是直接说出来还是藏在动作里，该煽情的地方怎么处理，幽默感从哪儿来。
- 推进：一场戏怎么起头、怎么收，背景怎么交代，哪里留白。
- 这位作者不做的事：三到五条，写清这本书里见不到的写法。
- 标志性手法：两三条，每条配一句你自己仿写的示例，不要抄原文句子。`;

  const whoIsChar = o => o.type === "single"
    ? `这是一张单人卡。AI 扮演的角色（{{char}}）是「${o.char || "出场最多的主要人物"}」。`
    : `这是一张世界卡，不扮演单个角色。{{char}} 是旁白，同时替书里除 {{user}} 以外的每个人说话和行动。`;
  const whoIsUser = o => o.role === "replace"
    ? `{{user}} 顶替书里的「${o.who}」。「${o.who}」由玩的人来演，AI 不替「${o.who}」说话、行动或写内心；其他人物按原著里对待「${o.who}」的方式对待 {{user}}。`
    : `{{user}} 是进入这个世界的原创人物，身份由玩的人自己定，卡里不替 {{user}} 设定身份、长相和过去。`;
  const lineDesc = ln => ln.kind === "if"
    ? `IF 线：${ln.note || "（没写具体假设，请挑一个原著里最关键的转折点，写它走向另一边）"}。从这一点开始和原著分岔：分岔点之前的事照原著，之后的原著剧情不再是既定事实。`
    : ln.kind === "au"
      ? `平行世界：${ln.note || "（没写具体世界，请换成现代都市）"}。人物的性格、说话方式和彼此之间的牵绊保留，世界背景按这里换掉；原著世界观里和它冲突的部分以这里为准。`
      : `原著里的时间点：${ln.note || "故事开头"}。开场白发生在这个时刻。在这之前原著里发生过的事都算数；在这之后的事还没发生，人物不知道，也不要提前写出来。`;

  const descSpec = o => o.type === "single"
    ? `description 只写这个人不随剧情变化的东西：身份来历、长相和穿着习惯、说话方式（给两三句一听就是他的口头语或句式，自己拟，不抄原文）、行事习惯、在意什么、怕什么、和重要的人怎么相处。随剧情阶段变化的处境不要写在这里，会按开场白另外写。500 字以内。`
    : `description 写两部分：① 旁白规则：第三人称叙述；不替 {{user}} 做决定、说话或写内心；每次回复停在需要 {{user}} 反应的地方；人物各有各的说话方式，不要都一个腔调。② 主要人物速写：每人两三句，写出能把他们区分开的脾气和说话方式${o.role === "replace" ? `（不包括「${o.who}」）` : ""}。700 字以内。`;
  const personaSpec = o => o.role === "replace"
    ? `user_persona：把「${o.who}」的身份、长相、过往、和各人的关系写成一段给玩的人用的人设，第二人称「你」，300 字以内。`
    : `user_persona：留空字符串。`;
  const greetingSpec = o => `greeting：开场白，300 到 500 字。从一个具体的场面切入，让 {{user}} 有事可做、有话可接，结尾停在需要 {{user}} 反应的地方。不替 {{user}} 说话、行动或写内心。${o.type === "single" ? "用第三人称写 {{char}} 的言行。" : "用旁白的第三人称写。"}称呼对方用 {{user}}。`;
  const lineEntrySpec = o => `entries：一到三条只在这条世界线生效的世界书条目，每条 200 字以内，客观陈述。必须有一条标题叫「此刻的处境」：现在是什么时候、在哪儿，主要人物各自的状态、彼此关系走到哪一步，{{char}} 此刻知道什么、不知道什么${o.role === "replace" ? `，以及「${o.who}」这个身份此刻的处境` : ""}。IF 线和平行世界再加一条，写清改动了什么、哪些原著设定作废。`;

  function basePrompt(o, book, material) {
    return `你是 SillyTavern（酒馆）角色卡作者。根据下面的设定资料，为小说《${book}》写一张角色卡的基础部分。所有文字用自己的话写，不照抄小说原文。

${whoIsChar(o)}
${whoIsUser(o)}

${descSpec(o)}
${personaSpec(o)}

${HUMAN}

设定资料：
${material}

只回复 JSON，格式：
{"char_name":"${o.type === "single" ? "角色名" : "卡名，一般用书名"}","world_overview":"世界观总纲，300 字以内：时代背景、规则或力量体系、主要势力格局","description":"见上面的要求","personality":"${o.type === "single" ? "性格要点，80 字以内，用短句，不堆形容词" : "这个故事的基调，60 字以内"}","scenario":"故事的常驻背景，100 字以内；不写具体哪一幕","mes_example":"两段示例对话，每段以 <START> 开头，下面是 {{user}}: 和 {{char}}: 的对白，让人听得出说话方式；自己写，不抄原文","user_persona":"见上面的要求","tags":["3 到 6 个标签"]}`;
  }
  function linePrompt(o, ln, book, base, material) {
    return `你在给小说《${book}》的酒馆角色卡写一个开场白，以及只在这个开场白下生效的世界书条目。用自己的话写，不照抄原文。

${whoIsChar(o)}
${whoIsUser(o)}
卡的基础设定已经写好，要和它保持一致：
${str(base.description).slice(0, 900)}

这个开场白叫「${ln.label}」。${lineDesc(ln)}

要写两样东西：
1. ${greetingSpec(o)}
2. ${lineEntrySpec(o)}

${HUMAN}

资料（人物经历按故事先后排列，用来判断这个时间点上发生过什么）：
${material}

只回复 JSON，格式：{"greeting":"开场白正文","entries":[{"title":"此刻的处境","content":"……"}]}`;
  }
  function stylePrompt(book, excerpts) {
    return `下面是小说《${book}》里抽出来的几段原文。${STYLE_SPEC}

原文片段：
${excerpts.map((x, i) => "【片段 " + (i + 1) + "】\n" + x).join("\n\n")}

只回复 JSON，格式：{"writing_style":"整份说明，各块之间换行"}`;
  }
  function manualStylePrompt(book) {
    return `我上传了小说《${book}》的文本（见附件）。请通读后做一件事：

${STYLE_SPEC}

只回复 JSON 代码块，格式：{"writing_style":"整份说明，各块之间换行"}`;
  }
  function manualPrompt(o, book, fullText) {
    const lines = o.lines.map((ln, i) => `${i + 1}. 「${ln.label}」：${lineDesc(ln)}`).join("\n");
    return `我${fullText ? "在这条消息最后贴了" : "上传了"}小说《${book}》的文本${fullText ? "" : "（见附件）"}。请通读后，帮我写一张 SillyTavern（酒馆）角色卡的全部内容。所有文字用你自己的话写，不要照抄小说原文。

一、这张卡
${whoIsChar(o)}
${whoIsUser(o)}
${descSpec(o)}
${personaSpec(o)}

二、开场白（lines）。每个开场白是一条世界线，一共 ${o.lines.length} 个，label 要和下面的名字完全一样：
${lines}
每个开场白写两样东西：
- ${greetingSpec(o)}
- ${lineEntrySpec(o)}

三、世界书（lore）。从全书整理 20 到 40 条设定：主要人物${o.type === "single" ? "（{{char}} 本人除外）" : ""}、地点、势力、物件、规则、重要往事。每条写 name、type（角色／地点／势力／物品／设定／事件 之一）、keys（聊天里一提到就该想起它的词，2 到 5 个，包括别名和称呼）、content（150 字以内，客观第三人称）。
${o.style === "auto" ? "\n四、文风（writing_style）。" + STYLE_SPEC + "\n" : ""}
${HUMAN}

最后只回复一个 JSON 代码块，不要别的话。格式：
{"char_name":"${o.type === "single" ? "角色名" : "卡名，一般用书名"}","world_overview":"世界观总纲，300 字以内","description":"……","personality":"${o.type === "single" ? "性格要点，80 字以内" : "故事基调，60 字以内"}","scenario":"故事的常驻背景，100 字以内","mes_example":"两段示例对话，每段以 <START> 开头","user_persona":"……","tags":["3 到 6 个标签"],"lines":[{"label":"开场白的名字","greeting":"开场白正文","entries":[{"title":"此刻的处境","content":"……"}]}],"lore":[{"name":"……","type":"角色","keys":["……"],"content":"……"}]${o.style === "auto" ? ',"writing_style":"……"' : ""}}${fullText ? "\n\n小说全文：\n<<<\n" + fullText + "\n>>>" : ""}`;
  }

  /* ───────── 把模型给的东西整理成卡库里的一张卡 ───────── */
  function makeLib(o, book, bookMeta, base, lineRes, lore, style) {
    const greetings = [], entries = [];
    entries.push({ title: "世界观总纲", keys: [], content: str(base.world_overview), blue: true, line: null });
    for (const e of lore) entries.push({ title: e.title, keys: e.keys, content: e.content, blue: !!e.blue, line: null });
    o.lines.forEach((ln, i) => {
      const r = lineRes[i] || {};
      greetings.push({ label: ln.label, kind: ln.kind, note: ln.note, text: str(r.greeting) });
      for (const x of arr(r.entries)) if (x && str(x.content)) entries.push({ title: ln.label + "｜" + (str(x.title) || "这条线的设定"), keys: [], content: str(x.content), blue: false, line: i });
    });
    return {
      id: newId("c"), created: Date.now(), book, bookId: (bookMeta && bookMeta.id) || "", src: (bookMeta && bookMeta.platform) || "", mode: o.mode,
      opts: { type: o.type, role: o.role, who: o.who, char: o.char },
      card: {
        name: str(base.char_name) || o.char || book, description: str(base.description), personality: str(base.personality), scenario: str(base.scenario),
        mes_example: str(base.mes_example), persona: str(base.user_persona), tags: arr(base.tags).map(String).slice(0, 8), greetings
      },
      entries: entries.filter(e => e.content),
      style: style ? { name: style.name, text: style.text } : null
    };
  }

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

    if (!S.base) {
      if (S.stop) throw { code: "cancelled" };
      h.setMsg("正在写角色卡的基础设定");
      const c = await h.ask(basePrompt(o, S.name, material));
      if (!c || typeof c !== "object" || Array.isArray(c) || !str(c.description)) throw { code: "invalid_json" };
      S.base = c;
    }
    if (h.tick) h.tick(1);
    for (let i = 0; i < o.lines.length; i++) {
      if (S.lineRes[i]) continue;
      if (S.stop) throw { code: "cancelled" };
      h.setMsg("正在写开场白 " + (i + 1) + " / " + o.lines.length + "：" + o.lines[i].label);
      const r = await h.ask(linePrompt(o, o.lines[i], S.name, S.base, material + "\n\n" + arcs));
      if (!r || !str(r.greeting)) throw { code: "invalid_json" };
      S.lineRes[i] = r;
      if (h.tick) h.tick(2 + i);
    }
    let style = null;
    if (o.style === "auto") {
      if (S.styleRes == null) {
        if (S.stop) throw { code: "cancelled" };
        h.setMsg("正在提炼这本书的文风");
        try {
          const n = S.chunks.length, idx = [...new Set([0, 1, 2, 3, 4].map(k => Math.min(n - 1, Math.floor(k * n / 5))))];
          const ex = idx.map(i => { const c = S.chunks[i]; const a = Math.max(0, Math.floor(c.length / 2) - 1100); return c.slice(a, a + 2200); });
          const r = await h.ask(stylePrompt(S.name, ex));
          S.styleRes = str(r && (r.writing_style || r.style));
        } catch (e) {
          // 只有「模型回的格式不对 / 没回内容」才跳过文风；密钥、网络这类错照常停下，点“继续”能接着来
          if (!(e && (e.code === "invalid_json" || e.code === "empty_completion"))) throw e;
          h.log("文风这一步模型回的格式不对，这张卡先不带文风，可以之后到文风库里再提炼"); S.styleRes = "";
        }
        if (S.styleRes) await styleUpsert("《" + S.name + "》", S.name, S.styleRes);
      }
      if (S.styleRes) style = { name: "《" + S.name + "》", text: S.styleRes };
    } else if (o.style) {
      const s = (await styleList()).find(x => x.id === o.style); if (s) style = { name: s.name, text: s.text };
    }
    let blueLeft = h.blue;
    const lore = [];
    for (const e of S.ents) {
      if (o.type === "single" && e === hit) continue;
      const blue = e.type === "设定" && blueLeft > 0; if (blue) blueLeft--;
      lore.push({ title: e.type + "｜" + e.name, keys: e.keys, content: "【" + e.name + "】" + e.content, blue });
    }
    const lib = makeLib(o, S.name, BOOKS.find(b => b.id === S.bookId), S.base, S.lineRes, lore, style);
    await cardPut(lib);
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
    const fixNl = t => { let out = "", inStr = false, esc = false;
      for (const ch of t) {
        if (inStr) { if (esc) { esc = false; out += ch; } else if (ch === "\\") { esc = true; out += ch; } else if (ch === '"') { inStr = false; out += ch; }
          else if (ch === "\n") out += "\\n"; else if (ch === "\r") out += ""; else if (ch === "\t") out += "\\t"; else out += ch; }
        else { if (ch === '"') inStr = true; out += ch; }
      }
      return out; };
    let best = null;
    for (const c of cands) for (const t of [c, fixNl(c), fixNl(c).replace(/,\s*([}\]])/g, "$1")]) {
      try { const v = JSON.parse(t); if (v && typeof v === "object" && !Array.isArray(v)) { if (v.description || v.lines) return v; best = best || v; } break; } catch (e) { }
    }
    if (best) return best;
    throw new Error("没认出来。请让 AI 只用一个 JSON 代码块重新发一次，再整段粘进来。");
  }
  function parseManual(text, o, book, bookMeta) {
    const v = parseLoose(text);
    if (!str(v.description)) throw new Error("回复里没有角色描述（description），可能没写完。让 AI 接着写完整再粘一次。");
    const listOf = x => Array.isArray(x) ? x : (x && typeof x === "object") ? Object.values(x) : [];
    const got = listOf(v.lines).filter(x => x && typeof x === "object" && str(x.greeting));
    if (!got.length) throw new Error("回复里没有开场白（lines 里的 greeting）。让 AI 补上再粘一次。");
    // 先按名字对（去掉括号空格再比）；剩下的只有在数量正好对得上时才按顺序配，否则宁可留空也不配错
    const key = x => cleanLabel(x).replace(/\s/g, "");
    const lineRes = o.lines.map(() => null), usedGot = new Set();
    o.lines.forEach((ln, i) => { const k = got.findIndex((x, n) => !usedGot.has(n) && key(x.label) === key(ln.label)); if (k >= 0) { lineRes[i] = got[k]; usedGot.add(k); } });
    const needIdx = lineRes.map((r, i) => r ? -1 : i).filter(i => i >= 0), restGot = got.map((x, n) => n).filter(n => !usedGot.has(n));
    if (needIdx.length && needIdx.length === restGot.length) { needIdx.forEach((i, k) => { lineRes[i] = got[restGot[k]]; usedGot.add(restGot[k]); }); }
    const missing = o.lines.filter((ln, i) => !lineRes[i]).map(ln => ln.label);
    // 没对上的开场白不丢，按 AI 给的名字另收一个
    const lines = o.lines.slice(), names = new Set(lines.map(l => l.label));
    got.forEach((x, n) => { if (usedGot.has(n)) return; let label = cleanLabel(x.label) || ("开场" + (lines.length + 1)); while (names.has(label)) label += "·2"; names.add(label);
      lines.push({ label, kind: "", note: "" }); lineRes.push(x); });
    // 没写的那几个开场白从卡里去掉（留空壳没用）
    const keep = lines.map((ln, i) => i).filter(i => lineRes[i]);
    const lines2 = keep.map(i => lines[i]), res2 = keep.map(i => {
      const r = lineRes[i], es = Array.isArray(r.entries) ? r.entries : (r.entries && typeof r.entries === "object") ? (("content" in r.entries) ? [r.entries] : Object.keys(r.entries).map(k => ({ title: k, content: r.entries[k] }))) : (str(r.entries) ? [r.entries] : []);
      return { greeting: r.greeting, entries: es.map(e => typeof e === "string" ? { title: "", content: e } : e) };
    });
    let blueLeft = 3;
    const lore = listOf(v.lore).filter(x => x && typeof x === "object" && str(x.name || x.title) && str(x.content)).map(x => {
      const name = str(x.name || x.title), type = str(x.type) || "设定", blue = type === "设定" && blueLeft > 0; if (blue) blueLeft--;
      const ks = Array.isArray(x.keys) ? x.keys.map(str) : str(x.keys).split(/[,，、;；\s]+/);
      const keys = [...new Set([name].concat(ks).filter(Boolean))].slice(0, 10);
      return { title: type + "｜" + name, keys, content: "【" + name + "】" + str(x.content), blue };
    });
    const st = str(v.writing_style);
    const lib = makeLib(Object.assign({}, o, { lines: lines2 }), book, bookMeta, v, res2, lore, st ? { name: "《" + book + "》", text: st } : null);
    return { lib, styleText: st, missing };
  }

  /* ───────── 导出成酒馆格式 ─────────
     only：null = 整张卡（多个开场白时，每条线的条目绑在各自的开场白上）；数字 = 只要这一条线 */
  const marker = label => "〔" + label + "〕";
  const styleBlock = st => '<writing_style name="' + String(st.name).replace(/"/g, "") + '">\n' + st.text.trim() + "\n</writing_style>";
  function build(lib, only) {
    const c = lib.card, all = c.greetings.map((g, i) => ({ g, i })).filter(x => str(x.g.text));
    const use = only == null ? all : all.filter(x => x.i === only);
    const bind = only == null && use.length > 1;       // 需要靠标记区分世界线
    const greet = use.map(x => (bind ? marker(x.g.label) + "\n\n" : "") + x.g.text);
    const list = [];
    for (const e of lib.entries) {
      if (e.line != null) {
        if (!use.some(x => x.i === e.line)) continue;
        const g = c.greetings[e.line];
        // 绑在开场白上的条目：开场白第一行的〔名字〕是它的触发词，扫描深度拉满，这样聊多久都还在
        list.push(bind ? { comment: e.title, key: [marker(g.label)], content: e.content, constant: false, position: 1, order: 200, scanDepth: 1000, whole: false }
          : { comment: e.title, key: [], content: e.content, constant: true, position: 1, order: 200, scanDepth: null });
      } else {
        const keys = arr(e.keys).filter(Boolean);
        const blue = !!e.blue || !keys.length;
        list.push({ comment: e.title, key: blue ? [] : keys, content: e.content, constant: blue, position: blue ? 0 : 1, order: blue ? 100 : 50, scanDepth: null });
      }
    }
    if (lib.style && str(lib.style.text)) list.push({ comment: "文风", key: [], content: styleBlock(lib.style), constant: true, position: 4, depth: 2, order: 300, scanDepth: null });
    const wi = list.map((e, uid) => ({
      uid, key: e.key, keysecondary: [], comment: e.comment, content: e.content, constant: e.constant, vectorized: false, selective: true, selectiveLogic: 0,
      addMemo: true, order: e.order, position: e.position, disable: false, excludeRecursion: false, preventRecursion: false, delayUntilRecursion: false,
      probability: 100, useProbability: true, depth: e.depth == null ? 4 : e.depth, group: "", groupOverride: false, groupWeight: 100, scanDepth: e.scanDepth,
      caseSensitive: null, matchWholeWords: e.whole === false ? false : null, useGroupScoring: null, automationId: "", role: e.position === 4 ? 0 : null, sticky: 0, cooldown: 0, delay: 0, displayIndex: uid
    }));
    const bookEntries = wi.map(e => ({
      id: e.uid, keys: e.key, secondary_keys: [], comment: e.comment, content: e.content, constant: e.constant, selective: true, insertion_order: e.order,
      enabled: true, position: e.position === 0 ? "before_char" : "after_char", use_regex: false,
      extensions: {
        position: e.position, exclude_recursion: false, display_index: e.uid, probability: 100, useProbability: true, depth: e.depth, selectiveLogic: 0,
        group: "", group_override: false, group_weight: 100, prevent_recursion: false, delay_until_recursion: false, scan_depth: e.scanDepth,
        match_whole_words: e.matchWholeWords, use_group_scoring: false, case_sensitive: null, automation_id: "", role: 0, vectorized: false, sticky: 0, cooldown: 0, delay: 0
      }
    }));
    const notes = ["根据《" + lib.book + "》整理。"];
    if (bind) notes.push("这张卡有 " + use.length + " 个开场白，每个是一条世界线：" + use.map(x => x.g.label).join("、") + "。每个开场白第一行的〔名字〕是触发那条线专属设定的标记，请不要删。");
    if (c.persona) notes.push("建议的 {{user}} 人设：" + c.persona);
    // 世界书的名字每张卡、每次改动都不一样：酒馆是按名字认世界书的，重名的话会悄悄沿用旧的那本
    const wname = [lib.book, c.name, only == null ? "" : c.greetings[only].label, (lib.id || "").slice(-4) + (lib.rev ? "-" + lib.rev : "")].filter(Boolean).join("·");
    const data = {
      name: c.name, description: c.description, personality: c.personality, scenario: c.scenario, first_mes: greet[0] || "", mes_example: c.mes_example || "",
      creator_notes: notes.join("\n"), system_prompt: "", post_history_instructions: "", alternate_greetings: greet.slice(1), tags: arr(c.tags), creator: "", character_version: "1.0",
      extensions: { world: wname, depth_prompt: { prompt: "", depth: 4, role: "system" } },
      character_book: { name: wname, description: "", scan_depth: 4, token_budget: 3072, recursive_scanning: false, extensions: {}, entries: bookEntries }
    };
    const now = Math.floor(Date.now() / 1000);
    return {
      v2: { spec: "chara_card_v2", spec_version: "2.0", data },
      v3: { spec: "chara_card_v3", spec_version: "3.0", data: Object.assign({}, data, { group_only_greetings: [], creation_date: now, modification_date: now }) },
      wb: JSON.stringify({ entries: Object.fromEntries(wi.map(e => [String(e.uid), e])) }, null, 2),
      stat: { blue: wi.filter(e => e.constant).length, green: wi.filter(e => !e.constant).length, bound: bind }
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
  async function drawLib() {
    const list = await cardList();
    const box = $("csLibList"); box.textContent = ""; freeUrls("lib");
    $("csLibCount").textContent = list.length ? list.length + " 张" : "";
    if (!list.length) { box.append(el("p", "hint", "还没有卡。在上面选一本书做一张，做好的卡都会存在这里，可以换图、修改、导出。")); return; }
    for (const c of list) {
      const d = el("div", "item"), w = el("div", "cscard"), img = el("img"), bd = el("div", "bd");
      img.alt = c.card.name + " 的封面"; thumb(img, c.id, c.card.name, "lib");
      bd.append(el("div", "t", c.card.name));
      bd.append(el("div", "s", ["来自《" + c.book + "》", c.src, c.opts.type === "world" ? "世界卡" : "单人卡", c.card.greetings.length + " 个开场白", "世界书 " + c.entries.length + " 条", new Date(c.created).toLocaleDateString()].filter(Boolean).join(" · ")));
      const row = el("div", "row"), open = el("button", "small primary", "打开"), png = el("button", "small", "存 PNG"), del = el("button", "small", "删除");
      open.onclick = () => openCard(c.id);
      png.onclick = async () => { png.disabled = true; try { $("csLibMsg").textContent = await fileOut("save", safe(c.card.name) + "_角色卡.png", await cardPng(c, null)); } catch (e) { $("csLibMsg").textContent = "没存成：" + ((e && e.message) || e); } png.disabled = false; };
      del.onclick = async () => {
        if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "确认删除"; return; }
        await kvDel(K_CARD + c.id); await kvDel(K_IMG + c.id); if ($("csCard").dataset.id === c.id) $("csCard").hidden = true; drawLib();
      };
      row.append(open, png, del); bd.append(row); w.append(img, bd); d.append(w); box.append(d);
    }
  }

  /* 卡的详情：换图、改字段、改开场白、调世界书、换文风、导出 */
  let openTok = 0;
  async function openCard(id, keep) {          // keep：原地重画（切蓝绿灯、删条目之后），不跳回顶部，展开的条目保持展开
    const tok = ++openTok;
    const box = $("csCard");
    const [lib, styles] = await Promise.all([cardGet(id), styleList()]);     // 要用的东西先读齐，下面一口气画完
    if (tok !== openTok) return;                                             // 期间又点开了别的卡，这次作废
    if (!lib) { box.hidden = true; return; }
    const y = window.scrollY, wasOpen = keep ? [...box.querySelectorAll("details")].map(d => d.open) : [];
    box.textContent = ""; box.hidden = false; box.dataset.id = id; freeUrls("card");
    const warn = el("p", "note warn", ""); warn.hidden = true;
    const save = async () => {
      lib.rev = Math.floor(Date.now() / 1000).toString(36).slice(-4);
      try { await cardPut(lib); warn.hidden = true; } catch (e) { warn.hidden = false; warn.textContent = "没存上：" + errText(e); }
      drawLib();
    };
    const redraw = async () => { await save(); await openCard(id, true); };
    const field = (label, val, rows, on, ph) => {
      const lb = el("label", null, label), t = rows ? el("textarea") : el("input");
      if (rows) t.rows = rows; else t.type = "text";
      t.value = val || ""; if (ph) t.placeholder = ph;
      t.onchange = () => { on(t.value); save(); };
      lb.append(t); return lb;
    };
    const head = el("div", "row fill"), h = el("h2", null, "卡：" + lib.card.name), close = el("button", "small", "收起");
    h.style.flex = "1"; close.style.flex = "0 0 auto"; close.onclick = () => { box.hidden = true; }; head.append(h, close); box.append(head, warn);
    box.append(el("p", "hint", "来自《" + lib.book + "》" + (lib.src ? " · " + lib.src : "") + " · " + (lib.mode === "manual" ? "手动做的" : "接口做的") + "。改完自动保存。"));

    const top = el("div", "cscard"), img = el("img"), bd = el("div", "bd"); img.alt = "封面"; thumb(img, id, lib.card.name, "card");
    const pick = el("input"); pick.type = "file"; pick.accept = "image/*"; pick.hidden = true;
    const chg = el("button", "small", "换图"), clr = el("button", "small", "用默认图"), imsg = el("span", "hint", "");
    chg.onclick = () => pick.click();
    pick.onchange = async () => { const f = pick.files[0]; if (!f) return; try { await kvPut(K_IMG + id, new Blob([await coverPng(f)], { type: "image/png" })); thumb(img, id, lib.card.name, "card"); drawLib(); imsg.textContent = "图换好了。"; } catch (e) { imsg.textContent = "这张图用不了：" + ((e && e.message) || e); } pick.value = ""; };
    clr.onclick = async () => { await kvDel(K_IMG + id); thumb(img, id, lib.card.name, "card"); drawLib(); };
    const r0 = el("div", "row"); r0.append(chg, clr, pick);
    bd.append(field("名字", lib.card.name, 0, v => { lib.card.name = v.trim() || lib.card.name; }), r0, imsg); top.append(img, bd); box.append(top);

    box.append(field("角色描述（description）", lib.card.description, 8, v => { lib.card.description = v; }));
    box.append(field("性格 / 基调（personality）", lib.card.personality, 2, v => { lib.card.personality = v; }));
    box.append(field("常驻背景（scenario）", lib.card.scenario, 2, v => { lib.card.scenario = v; }));
    box.append(field("示例对话（mes_example）", lib.card.mes_example, 4, v => { lib.card.mes_example = v; }));
    box.append(field("标签（用逗号隔开）", arr(lib.card.tags).join("，"), 0, v => { lib.card.tags = v.split(/[,，、\s]+/).filter(Boolean).slice(0, 12); }));
    if (lib.card.persona || lib.opts.role === "replace") {
      box.append(field("你的人设（贴到酒馆的 User 设定里）", lib.card.persona, 4, v => { lib.card.persona = v; }));
      const cp = el("button", "small", "复制你的人设"); cp.onclick = async () => { cp.textContent = (await copyText(lib.card.persona || "")) ? "已复制" : "复制失败，长按上面的文字自己复制"; }; box.append(cp);
    }

    box.append(el("h2", null, "开场白（" + lib.card.greetings.length + " 个）"));
    lib.card.greetings.forEach((g, i) => {
      const d = el("div", "csline");
      d.append(field("第 " + (i + 1) + " 个：名字", g.label, 0, v => {
        let nv = cleanLabel(v) || g.label;
        while (lib.card.greetings.some((x, k) => k !== i && x.label === nv)) nv += "·2";      // 名字不能重：它是切换世界线的标记
        for (const e of lib.entries) if (e.line === i && e.title.indexOf(g.label + "｜") === 0) e.title = nv + "｜" + e.title.slice(g.label.length + 1);
        g.label = nv;
      }));
      if (g.kind) d.append(el("p", "hint", KIND[g.kind] + (g.note ? "：" + g.note : "")));
      d.append(field("正文", g.text, 8, v => { g.text = v; }));
      const n = lib.entries.filter(e => e.line === i).length;
      const row = el("div", "row"), rm = el("button", "small", "删掉这个开场白");
      rm.disabled = lib.card.greetings.length < 2;
      rm.onclick = async () => {
        if (rm.dataset.sure !== "1") { rm.dataset.sure = "1"; rm.textContent = "确认删除（连同它专属的 " + n + " 条设定）"; return; }
        rm.disabled = true;
        lib.card.greetings.splice(i, 1);
        lib.entries = lib.entries.filter(e => e.line !== i).map(e => (e.line != null && e.line > i) ? Object.assign(e, { line: e.line - 1 }) : e);
        await redraw();
      };
      row.append(el("span", "hint", "专属设定 " + n + " 条"), rm); d.append(row); box.append(d);
    });
    const addG = el("button", "small", "＋ 手动加一个开场白");
    addG.onclick = async () => { addG.disabled = true; let label = "开场" + (lib.card.greetings.length + 1); while (lib.card.greetings.some(x => x.label === label)) label += "·2";
      lib.card.greetings.push({ label, kind: "", note: "", text: "" }); await redraw(); };
    box.append(addG);

    const st = build(lib, null).stat;
    box.append(el("h2", null, "世界书（" + lib.entries.length + " 条）"));
    box.append(el("p", "hint", "蓝灯 " + st.blue + " 条每轮都发；绿灯 " + st.green + " 条提到触发词才发。" + (st.bound ? "带〔〕的条目绑在对应的开场白上，切换开场白自动换。" : "")));
    const eb = el("div", "list");
    lib.entries.forEach((e, i) => {
      const d = el("details"), m = el("summary");
      const lamp = el("i", "lamp " + ((e.line == null && (e.blue || !arr(e.keys).length)) ? "b" : "g"));
      m.append(lamp, document.createTextNode((e.line != null ? "〔" + ((lib.card.greetings[e.line] || {}).label || "?") + "〕" : "") + e.title));
      d.append(m);
      if (e.line == null) {
        const tg = el("button", "small", e.blue ? "现在是蓝灯：改成绿灯" : "现在是绿灯：改成蓝灯");
        tg.onclick = async () => { tg.disabled = true; e.blue = !e.blue; await redraw(); };
        d.append(tg, field("触发词（用逗号隔开）", arr(e.keys).join("，"), 0, v => { e.keys = v.split(/[,，、]+/).map(x => x.trim()).filter(Boolean); }));
      } else {
        const sel = el("select"); sel.setAttribute("aria-label", "绑在哪个开场白上");
        lib.card.greetings.forEach((g, k) => { const o = el("option", null, "绑在开场白：" + g.label); o.value = String(k); sel.append(o); });
        const o2 = el("option", null, "不绑了，变成普通条目"); o2.value = ""; sel.append(o2);
        sel.value = String(e.line);
        sel.onchange = async () => { e.line = sel.value === "" ? null : +sel.value; if (e.line == null) { e.blue = true; e.keys = []; } await redraw(); };
        d.append(sel);
      }
      d.append(field("内容", e.content, 5, v => { e.content = v; }));
      const rm = el("button", "small", "删掉这条");
      rm.onclick = async () => { if (rm.dataset.sure !== "1") { rm.dataset.sure = "1"; rm.textContent = "确认删掉"; return; } rm.disabled = true; lib.entries.splice(i, 1); await redraw(); };
      d.append(rm); eb.append(d);
    });
    box.append(eb);

    const sl = el("label", null, "文风"), ss = el("select");
    const add = (v, t) => { const o = el("option", null, t); o.value = v; ss.append(o); };
    add("", "不带文风"); if (lib.style) add("keep", "现在带的：" + lib.style.name);
    for (const s of styles) add(s.id, "换成文风库里的：" + s.name);
    ss.value = lib.style ? "keep" : "";
    ss.onchange = async () => { if (ss.value === "") lib.style = null; else if (ss.value !== "keep") { const s = styles.find(x => x.id === ss.value); if (s) lib.style = { name: s.name, text: s.text }; } await redraw(); };
    sl.append(ss); box.append(sl);

    box.append(el("h2", null, "导出"));
    const ol = el("label", null, "导出哪些开场白"), os = el("select");
    add2(os, "", lib.card.greetings.length > 1 ? "整张卡：全部开场白，切换时自动换设定（酒馆用这个）" : "整张卡");
    if (lib.card.greetings.length > 1) lib.card.greetings.forEach((g, k) => add2(os, String(k), "只要「" + g.label + "」这一条线（别的软件不认自动切换时用）"));
    ol.append(os); box.append(ol);
    const only = () => os.value === "" ? null : +os.value;
    const tail = () => only() == null ? "" : "_" + safe(lib.card.greetings[only()].label);
    const msg = el("p", "hint", "");
    const mk = (label, cls, act, fn) => { const b = el("button", cls, label); b.onclick = async () => { b.disabled = true; try { const [n, dta] = await fn(); msg.textContent = (await fileOut(act, n, dta)) || ""; } catch (e) { msg.textContent = "没成：" + ((e && e.message) || e); } b.disabled = false; }; return b; };
    const pngOut = async () => [safe(lib.card.name) + tail() + "_角色卡.png", await cardPng(lib, only())];
    const jsonOut = async () => [safe(lib.card.name) + tail() + "_角色卡.json", JSON.stringify(build(lib, only()).v2, null, 2)];
    const wbOut = async () => [safe(lib.book) + tail() + "_世界书.json", build(lib, only()).wb];
    const r1 = el("div", "row fill"), r2 = el("div", "row fill"), r3 = el("div", "row fill");
    r1.append(mk("PNG 卡存到手机", "primary", "save", pngOut), mk("发送 PNG 卡", null, "share", pngOut));
    r2.append(mk("JSON 卡存到手机", null, "save", jsonOut), mk("发送 JSON 卡", null, "share", jsonOut));
    r3.append(mk("单独的世界书存到手机", null, "save", wbOut), mk("发送世界书", null, "share", wbOut));
    box.append(r1, r2, r3, msg);
    box.append(el("p", "hint", "PNG 卡里已经带着开场白和世界书，酒馆里直接导入这一张图就行；导入时会问要不要导入内嵌的世界书，选是。JSON 卡内容一样，只是没有图。在这里改过之后要重新导出、重新导入才生效。"));
    if (keep) { [...box.querySelectorAll("details")].forEach((d, k) => { if (wasOpen[k]) d.open = true; }); window.scrollTo(0, y); }
    else box.scrollIntoView({ block: "start" });
  }
  function add2(sel, v, t) { const o = el("option", null, t); o.value = v; sel.append(o); }

  /* ───────── 文风库 ───────── */
  async function drawStyles() {
    const list = await styleList();
    const box = $("csStyleList"); box.textContent = "";
    $("csStyleCount").textContent = list.length ? list.length + " 个" : "";
    if (!list.length) { box.append(el("p", "hint", "还没有存文风。")); return; }
    for (const s of list) {
      const d = el("details"), m = el("summary", null, s.name + (s.book && s.name.indexOf(s.book) < 0 ? "（来自《" + s.book + "》）" : ""));
      const name = el("input"); name.type = "text"; name.value = s.name; name.setAttribute("aria-label", "文风的名字");
      name.onchange = async () => { s.name = name.value.trim() || s.name; await stylePut(s); drawStyles(); drawStyleSelect(); };
      const ta = el("textarea"); ta.rows = 10; ta.value = s.text; ta.setAttribute("aria-label", "文风内容");
      ta.onchange = async () => { s.text = ta.value; await stylePut(s); };
      const row = el("div", "row"), cp = el("button", "small primary", "复制（带标签）"), del = el("button", "small", "删除");
      cp.onclick = async () => { cp.textContent = (await copyText(styleBlock({ name: s.name, text: ta.value }))) ? "已复制" : "复制失败"; setTimeout(() => { cp.textContent = "复制（带标签）"; }, 1500); };
      del.onclick = async () => { if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "确认删除"; return; } await kvDel(K_STYLE + s.id); drawStyles(); drawStyleSelect(); };
      row.append(cp, del); d.append(m, name, ta, row); box.append(d);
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
    $("cardChar").addEventListener("input", drawForm);
    $("cardBook").addEventListener("change", drawForm);
    $("csLineAdd").onclick = () => { if (form.lines.length >= 8) return; form.lines.push({ label: "", kind: "canon", note: "" }); saveForm(); drawLines(); };

    const manualMsg = t => { $("csManualMsg").textContent = t; };
    const doCopy = async full => {
      const o = readForm(), bad = checkForm(o); if (bad) { manualMsg(bad); return; }
      if (!curBook()) { manualMsg("先从书架选一本书。"); return; }
      let text = "";
      if (full) { try { text = await bookText(curBook().id); } catch (e) { } if (!text) { manualMsg("这本书读不出来。"); return; } }
      const p = manualPrompt(o, bookName(), text);
      manualMsg((await copyText(p)) ? "已复制（" + p.length.toLocaleString() + " 字）。去发给 AI" + (full ? "" : "，记得把这本书的 TXT 一起发过去") + "，再把回复粘回来。" : "复制失败，可能是系统不让。");
    };
    $("csCopy").onclick = () => doCopy(false);
    $("csCopyFull").onclick = () => doCopy(true);
    $("csParse").onclick = async () => {
      const o = readForm(), raw = $("csPaste").value;
      if (!raw.trim()) { manualMsg("先把 AI 的回复粘进来。"); return; }
      try {
        const { lib, styleText, missing } = parseManual(raw, o, bookName(), curBook());
        await cardPut(lib);
        if (S.coverFile) { try { await kvPut(K_IMG + lib.id, new Blob([await coverPng(S.coverFile)], { type: "image/png" })); } catch (e) { } }
        if (styleText) await styleUpsert("《" + lib.book + "》", lib.book, styleText);
        else if (o.style && o.style !== "auto") { const s = (await styleList()).find(x => x.id === o.style); if (s) { lib.style = { name: s.name, text: s.text }; await cardPut(lib); } }
        $("csPaste").value = ""; manualMsg("做好了，已存进卡库：" + lib.card.name + "，开场白 " + lib.card.greetings.length + " 个，世界书 " + lib.entries.length + " 条。"
          + (missing.length ? "注意：AI 没写这几个开场白：" + missing.join("、") + "。可以让它补，或在卡里手动加。" : ""));
        await drawLib(); await drawStyles(); await drawStyleSelect(); openCard(lib.id);
      } catch (e) { manualMsg(errText(e)); }
    };

    const styleMsg = t => { $("csStyleMsg").textContent = t; };
    $("csStyleNew").onclick = async () => { await stylePut({ id: newId("s"), created: Date.now(), name: "新文风", book: "", text: "" }); await drawStyles(); drawStyleSelect(); const d = $("csStyleList").querySelector("details"); if (d) d.open = true; };
    $("csStyleManual").onclick = async () => {
      if (!curBook()) { styleMsg("先在最上面选一本书。"); return; }
      const ok = await copyText(manualStylePrompt(bookName()));
      $("csStyleManualBox").hidden = false; $("csStyleManualBox").style.display = "flex";
      styleMsg(ok ? "" : "复制失败，可能是系统不让。");
    };
    $("csStyleSave").onclick = async () => {
      const raw = $("csStylePaste").value.trim(); if (!raw) { styleMsg("先把 AI 的回复粘进来。"); return; }
      let text = "";
      try { const v = parseLoose(raw); text = str(v && (v.writing_style || v.style)); } catch (e) { }
      if (!text) { const m = raw.match(/<writing_style[^>]*>([\s\S]*?)<\/writing_style>/); text = m ? m[1].trim() : raw; }   // 没按 JSON 回也收下
      await styleUpsert("《" + bookName() + "》", bookName(), text);
      $("csStylePaste").value = ""; $("csStyleManualBox").hidden = true; $("csStyleManualBox").style.display = "none";
      styleMsg("已存进文风库。"); await drawStyles(); drawStyleSelect();
    };
    $("csStyleApi").onclick = async () => {
      const b = curBook(); if (!b) { styleMsg("先在最上面选一本书。"); return; }
      const p = prof(); if (!p || !p.api_base || !p.api_key || !p.model) { styleMsg(ERR.nokey || "先到“密钥”里填好模型接口。"); return; }
      const btn = $("csStyleApi"); btn.disabled = true; styleMsg("正在读这本书的几段原文，提炼文风…");
      try {
        const text = String(await bookText(b.id) || ""); if (text.length < 2000) throw new Error("这本书太短了，提炼不出文风。");
        const ex = [0.05, 0.25, 0.5, 0.7, 0.9].map(f => { const a = Math.floor(text.length * f); const nl = text.indexOf("\n", a); return text.slice(nl > 0 ? nl : a, (nl > 0 ? nl : a) + 2200); });
        const r = parseJson(await apiText(stylePrompt(bookName(), ex)));
        const st = str(r && (r.writing_style || r.style)); if (!st) throw new Error("模型没给出内容，再试一次。");
        await styleUpsert("《" + bookName() + "》", bookName(), st);
        styleMsg("已存进文风库。"); await drawStyles(); drawStyleSelect();
      } catch (e) { styleMsg("没提炼成：" + errText(e)); }
      btn.disabled = false;
    };

    $("csStyleManualBox").style.display = "none";
    drawLines(); drawForm(); drawStyleSelect(); drawLib(); drawStyles();
  }

  window.CS = { readForm, checkForm, finishApi, openCard, build, parseManual, parseLoose, manualPrompt, basePrompt, linePrompt, stylePrompt, drawLib, drawStyles, refresh: () => { drawForm(); } };
  try { init(); } catch (e) { console.error(e); }
})();
