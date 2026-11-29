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
    const old = (await styleList()).find(x => x.name === name && x.book === book);
    await stylePut(old ? Object.assign(old, { text, created: Date.now() }) : { id: newId("s"), created: Date.now(), name, book, text });
  }

  // 模型有时把一段话回成对象或数组（比如把「两部分」拆成两个键），摊平成文字，别存成 [object Object]
  const flat = v => v == null ? "" : typeof v === "string" ? v : Array.isArray(v) ? v.map(flat).filter(Boolean).join("\n") : typeof v === "object" ? Object.keys(v).map(k => { const t = flat(v[k]); return t ? (/^\d+$/.test(k) ? t : k + "：" + t) : ""; }).filter(Boolean).join("\n") : String(v);
  const str = v => flat(v).trim();
  const arr = v => Array.isArray(v) ? v : [];
  const listOf = x => Array.isArray(x) ? x : (x && typeof x === "object") ? Object.values(x) : [];
  const errText = e => (e && (ERR[e.code] || e.message)) || (e && e.code === "invalid_json" ? "模型回的格式不对，再试一次。" : e && e.code === "empty_completion" ? "模型没回内容，再试一次。" : String(e));
  const cleanLabel = v => str(v).replace(/[〔〕「」『』《》"“”\n\r]/g, "").trim().slice(0, 16);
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
  const LEN = { short: "300 到 500 字", std: "600 到 900 字", long: "1000 到 1500 字" };
  const BATCH_N = { short: 5, std: 4, long: 3 };          // 手动模式一次让 AI 写几个，太多它会写不完
  let form = { mode: "api", type: "single", role: "oc", who: "", style: "", aiN: 10, aiHow: "write", focus: "", len: "std", blank: true, index: true, lines: [] };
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
      const name = el("input"); name.type = "text"; name.value = ln.label; name.maxLength = 16; name.placeholder = "起个名字，比如：初遇"; name.style.flex = "1";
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
    add("auto", "顺便提炼这本书的文风，带进卡里");
    for (const s of list) add(s.id, "文风库：" + s.name);
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : "";
    form.style = sel.value;
  }
  function drawForm() {
    for (const b of $("csMode").children) b.setAttribute("aria-checked", String(b.dataset.v === form.mode));
    $("csType").value = form.type; $("csRole").value = form.role; $("csWho").value = form.who;
    $("csAiN").value = form.aiN; $("csAiHow").value = form.aiHow; $("csFocus").value = form.focus; $("csLen").value = form.len;
    $("csBlank").checked = !!form.blank; $("csIndex").checked = !!form.index;
    $("csWhoBox").hidden = form.role !== "replace";
    $("csApiBox").hidden = form.mode !== "api"; $("csApiBox").style.display = form.mode === "api" ? "flex" : "none";
    $("csManualBox").hidden = form.mode !== "manual"; $("csManualBox").style.display = form.mode === "manual" ? "flex" : "none";
    const cc = $("cardChar"); if (cc && cc.parentElement) cc.parentElement.hidden = form.type !== "single";
    const warn = checkForm(readForm()); $("csWarn").hidden = !warn; $("csWarn").textContent = warn || "";
    const b = BOOKS.find(x => x.id === $("cardBook").value);
    $("csCopyFull").hidden = !(b && b.chars <= 60000);
  }
  function readForm() {
    const names = new Set(["空白开场"]);
    const lines = form.lines.map((l, i) => ({ label: uniq(cleanLabel(l.label) || ("我的开场" + (i + 1)), names), kind: KIND[l.kind] ? l.kind : "canon", note: str(l.note), teaser: "" }));
    return {
      mode: form.mode, type: form.type, role: form.role, who: str(form.who), style: form.style, lines, char: str(($("cardChar") || {}).value),
      aiN: Math.max(0, Math.min(20, Math.round(+form.aiN) || 0)), aiHow: form.aiHow === "pick" ? "pick" : "write", focus: str(form.focus),
      len: LEN[form.len] ? form.len : "std", blank: !!form.blank, index: !!form.index
    };
  }
  function checkForm(o) {
    if (o.role === "replace" && !o.who) return "选了“顶替书里的一个人”，要写上顶替谁。";
    if (o.type === "single" && o.role === "replace" && !o.char) return "单人卡又要顶替书里的人时，请在上面“做成角色卡的角色”里写清 AI 演谁（不能和你顶替的是同一个人）。想让 AI 演所有人，就把卡的类型改成世界卡。";
    if (o.type === "single" && o.role === "replace" && o.char === o.who) return "单人卡里 AI 演的角色和你要顶替的是同一个人。要么换一个角色给 AI 演，要么把卡的类型改成世界卡。";
    if (!o.aiN && !o.lines.length && !o.blank) return "一个开场白都没有：让 AI 想几个，或者自己指定一个，或者勾上空白开场白。";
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
    ? `IF 线：${ln.note || "挑原著里一个关键的选择，写它走向另一边"}。从这一点开始和原著分岔：分岔点之前的事照原著，之后的原著剧情不再是既定事实。`
    : ln.kind === "au"
      ? `平行世界：${ln.note || "换成现代都市"}。人物的性格、说话方式和彼此之间的牵绊保留，世界背景按这里换掉；原著世界观里和它冲突的部分以这里为准。`
      : `原著里的时间点：${ln.note || "故事开头"}。开场白发生在这个时刻。在这之前原著里发生过的事都算数；在这之后的事还没发生，人物不知道，也不要提前写出来。`;

  const descSpec = o => o.type === "single"
    ? `description 只写这个人不随剧情变化的东西：身份来历、长相和穿着习惯、说话方式（给两三句一听就是他的口头语或句式，自己拟，不抄原文）、行事习惯、在意什么、怕什么、和重要的人怎么相处。随剧情阶段变化的处境不要写在这里，会按开场白另外写。500 字以内。`
    : `description 写两部分：① 旁白规则：第三人称叙述；不替 {{user}} 做决定、说话或写内心；每次回复停在需要 {{user}} 反应的地方；人物各有各的说话方式，不要都一个腔调。② 主要人物速写：每人两三句，写出能把他们区分开的脾气和说话方式${o.role === "replace" ? `（不包括「${o.who}」）` : ""}。700 字以内。`;
  const personaSpec = o => o.role === "replace"
    ? `user_persona：把「${o.who}」的身份、长相、过往、和各人的关系写成一段给玩的人用的人设，第二人称「你」，300 字以内。`
    : `user_persona：留空字符串。`;
  const greetingSpec = o => `greeting：开场白，${LEN[o.len] || LEN.std}。写成一段完整的小说场景，不是提纲：
   · 从这个时刻特有的一个画面或一句话切入。季节、地点、手边的东西要写实，写这个故事里才有的。
   · 写出${o.type === "single" ? " {{char}} " : "这场戏里最要紧的那个人"}此刻心里压着的事：想要什么，卡在哪里，这一刻对他意味着什么。可以带一点前情，只带和这一幕有关的。
   · 叙述可以有态度、有偏心，不必四平八稳。
   · 结尾停在一句话、一个动作或一个没说完的念头上，让 {{user}} 自然接得上。
   · {{user}} 可以在场，可以被看见、被等、被碰到，但不替 {{user}} 说话、做决定或写内心。称呼对方一律写 {{user}}。${o.type === "single" ? "用第三人称写 {{char}}。" : "用旁白的第三人称写。"}`;
  const teaserSpec = `teaser：一句最能代表这个开场的台词或钩子，30 字以内，放在开场目录里给人挑。`;
  const lineEntrySpec = o => `entries：一到三条只在这条世界线生效的世界书条目，每条 200 字以内，客观陈述。必须有一条标题叫「此刻的处境」：现在是什么时候、在哪儿，主要人物各自的状态、彼此关系走到哪一步，{{char}} 此刻知道什么、不知道什么${o.role === "replace" ? `，以及「${o.who}」这个身份此刻的处境` : ""}。IF 线和平行世界再加一条，写清改动了什么、哪些原著设定作废。`;
  const ideaSpec = (o, n, have) => `一共 ${n} 个，要拉开差距，别都是一个味道。大致覆盖：
- 原著里的关键时刻：开头、关系的转折、最难的时候、结局之后。
- IF 线：某个关键选择走了另一边。
- 平行世界或身份对调：换个时代、换个行当，或者 {{user}} 来自别处、书里的人来到现实。
- 一两个轻松日常或好笑的，一两个情绪重的。
每个点子要能一眼看出这场戏的看点，不要「日常相处」这种空泛的。贴着这本书的人物和关系来想，用上书里特有的东西（某个地点、某件旧事、某个只有他们懂的梗）。${o.focus ? "\n玩的人想要的方向：" + o.focus + "。" : ""}${have.length ? "\n已经有的这些不要重复：" + have.join("、") + "。" : ""}
每个点子给四样：label（小标题，12 字以内，像章节名）、teaser（一句台词或一句钩子，30 字以内）、kind（canon、if、au 三选一）、premise（一两句话说清：什么时候、发生了什么、和原著哪里不同）。`;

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
  function ideasPrompt(o, book, base, material, n, have) {
    return `你在给小说《${book}》的酒馆角色卡想开场白的点子。先不写正文，只出点子，给玩的人挑。

${whoIsChar(o)}
${whoIsUser(o)}
卡的基础设定：
${str(base.description).slice(0, 700)}

${ideaSpec(o, n, have)}

资料（人物经历按故事先后排列）：
${material}

只回复 JSON，格式：{"ideas":[{"label":"小标题","teaser":"一句钩子","kind":"canon","premise":"一两句话"}]}`;
  }
  function linePrompt(o, ln, book, base, material) {
    return `你在给小说《${book}》的酒馆角色卡写一个开场白，以及只在这个开场白下生效的世界书条目。用自己的话写，不照抄原文。

${whoIsChar(o)}
${whoIsUser(o)}
卡的基础设定已经写好，要和它保持一致：
${str(base.description).slice(0, 900)}

这个开场白叫「${ln.label}」。${lineDesc(ln)}${ln.teaser ? "\n目录里给它配的一句话是：" + ln.teaser : ""}

要写三样东西：
1. ${greetingSpec(o)}
2. ${teaserSpec}
3. ${lineEntrySpec(o)}

${HUMAN}

资料（人物经历按故事先后排列，用来判断这个时间点上发生过什么）：
${material}

只回复 JSON，格式：{"greeting":"开场白正文","teaser":"一句钩子","entries":[{"title":"此刻的处境","content":"……"}]}`;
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
  // 手动第一步：基础设定 + 世界书 +（文风）+ 开场点子。开场白正文放到第二步分批写，免得一次写不完
  function manualPrompt(o, book, fullText) {
    const sec = ["一、这张卡\n" + whoIsChar(o) + "\n" + whoIsUser(o) + "\n" + descSpec(o) + "\n" + personaSpec(o),
    "二、世界书（lore）。从全书整理 20 到 40 条设定：主要人物" + (o.type === "single" ? "（{{char}} 本人除外）" : "") + "、地点、势力、物件、规则、重要往事。每条写 name、type（角色／地点／势力／物品／设定／事件 之一）、keys（聊天里一提到就该想起它的词，2 到 5 个，包括别名和称呼）、content（150 字以内，客观第三人称）。"];
    if (o.aiN) sec.push("三、开场白的点子（ideas）。先不写正文，只出点子。" + ideaSpec(o, o.aiN, o.lines.map(l => l.label)));
    if (o.style === "auto") sec.push((o.aiN ? "四" : "三") + "、文风（writing_style）。" + STYLE_SPEC);
    return `我${fullText ? "在这条消息最后贴了" : "上传了"}小说《${book}》的文本${fullText ? "" : "（见附件）"}。请通读后，帮我准备一张 SillyTavern（酒馆）角色卡。所有文字用你自己的话写，不要照抄小说原文。

${sec.join("\n\n")}

${HUMAN}

最后只回复一个 JSON 代码块，不要别的话。格式：
{"char_name":"${o.type === "single" ? "角色名" : "卡名，一般用书名"}","world_overview":"世界观总纲，300 字以内","description":"……","personality":"${o.type === "single" ? "性格要点，80 字以内" : "故事基调，60 字以内"}","scenario":"故事的常驻背景，100 字以内","mes_example":"两段示例对话，每段以 <START> 开头","user_persona":"……","tags":["3 到 6 个标签"],"lore":[{"name":"……","type":"角色","keys":["……"],"content":"……"}]${o.aiN ? ',"ideas":[{"label":"小标题","teaser":"一句钩子","kind":"canon","premise":"一两句话"}]' : ""}${o.style === "auto" ? ',"writing_style":"……"' : ""}}${fullText ? "\n\n小说全文：\n<<<\n" + fullText + "\n>>>" : ""}`;
  }
  const optsOf = lib => ({ type: lib.opts.type, role: lib.opts.role, who: lib.opts.who, char: lib.opts.char || lib.card.name, len: lib.opts.len || "std", focus: lib.opts.focus || "" });
  // 手动第二步：写选中的几个开场白
  function manualWritePrompt(lib, picks) {
    const o = optsOf(lib);
    return `我们接着做小说《${lib.book}》的酒馆角色卡（小说文本在这个对话前面；要是新开的对话，我会把 TXT 一起发给你）。现在写下面 ${picks.length} 个开场白。用你自己的话写，不照抄原文。

${whoIsChar(o)}
${whoIsUser(o)}
卡的基础设定已经写好，要和它保持一致：
${str(lib.card.description).slice(0, 900)}

要写的开场白（回复里的 label 要和下面的名字完全一样）：
${picks.map((ln, i) => (i + 1) + ". " + ln.label + "：" + lineDesc(ln) + (ln.teaser ? "（目录里配的一句话：" + ln.teaser + "）" : "")).join("\n")}

每个开场白写三样东西：
1. ${greetingSpec(o)}
2. ${teaserSpec}
3. ${lineEntrySpec(o)}

${HUMAN}

只回复一个 JSON 代码块，不要别的话。格式：
{"lines":[{"label":"开场白的名字","teaser":"一句钩子","greeting":"开场白正文","entries":[{"title":"此刻的处境","content":"……"}]}]}`;
  }
  function manualIdeasPrompt(lib, n) {
    const o = optsOf(lib), have = lib.card.greetings.map(g => g.label).concat(arr(lib.ideas).map(x => x.label));
    return `我们接着做小说《${lib.book}》的酒馆角色卡（小说文本在这个对话前面；要是新开的对话，我会把 TXT 一起发给你）。再帮我想一批开场白的点子，先不写正文。

${whoIsChar(o)}
${whoIsUser(o)}

${ideaSpec(o, n, have)}

只回复一个 JSON 代码块，格式：{"ideas":[{"label":"小标题","teaser":"一句钩子","kind":"canon","premise":"一两句话"}]}`;
  }

  /* ───────── 把模型给的东西整理成卡库里的一张卡 ───────── */
  const BLANK = () => ({ label: "空白开场", kind: "blank", note: "", teaser: "留给你自己写第一幕", text: "（空白开场。把这段话改成你想要的第一幕，或者直接发出你的第一句话，故事从你写的地方开始。）" });
  function normIdeas(list, names, picked) {
    return listOf(list).filter(x => x && typeof x === "object" && str(x.label || x.title)).map(x => ({
      label: uniq(cleanLabel(x.label || x.title), names), teaser: str(x.teaser).slice(0, 60), kind: normKind(x.kind), note: str(x.premise || x.note), picked: picked !== false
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
    const pos = putGreeting(lib, { label: ln.label, kind: ln.kind || "", note: ln.note || "", teaser: str(ln.teaser) || str(res.teaser).slice(0, 60), text: str(res.greeting) });
    for (const x of normEntries(res.entries)) lib.entries.push({ title: ln.label + "｜" + (str(x.title) || "这条线的设定"), keys: [], content: str(x.content), blue: false, line: pos });
  }
  function makeLib(o, book, bookMeta, base, written, ideas, lore, style) {
    const lib = {
      id: newId("c"), created: Date.now(), book, bookId: (bookMeta && bookMeta.id) || "", src: (bookMeta && bookMeta.platform) || "", mode: o.mode,
      opts: { type: o.type, role: o.role, who: o.who, char: o.char, len: o.len, focus: o.focus, index: !!o.index },
      card: {
        name: str(base.char_name) || o.char || book, description: str(base.description), personality: str(base.personality), scenario: str(base.scenario),
        mes_example: str(base.mes_example), persona: str(base.user_persona), tags: arr(base.tags).map(String).slice(0, 8), greetings: []
      },
      entries: [{ title: "世界观总纲", keys: [], content: str(base.world_overview), blue: true, line: null }].concat(lore.map(e => ({ title: e.title, keys: e.keys, content: e.content, blue: !!e.blue, line: null }))).filter(e => e.content),
      ideas: ideas || [],
      style: style ? { name: style.name, text: style.text } : null
    };
    if (o.blank) lib.card.greetings.push(BLANK());
    for (const w of written) addGreeting(lib, w.line, w.res);
    return lib;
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
        const r = await h.ask(ideasPrompt(o, S.name, S.base, mat, o.aiN, o.lines.map(l => l.label)));
        const got = normIdeas(r && r.ideas, new Set(o.lines.map(l => l.label).concat(["空白开场"])), o.aiHow === "write");
        if (!got.length) throw { code: "invalid_json" };
        S.ideas = got.slice(0, o.aiN);
      }
      if (h.tick) h.tick(++step);
    }
    // 这次要写的：你指定的那几个，加上（选了“直接全写”时）AI 想的全部
    if (!S.plan) S.plan = o.lines.map(l => Object.assign({}, l)).concat(o.aiHow === "write" ? (S.ideas || []) : []);
    for (let i = 0; i < S.plan.length; i++) {
      if (!S.lineRes[i]) {
        if (S.stop) throw { code: "cancelled" };
        h.setMsg("正在写开场白 " + (i + 1) + " / " + S.plan.length + "：" + S.plan[i].label);
        let r = null;
        for (let t = 0; t < 2 && !r; t++) {
          try { const v = await h.ask(linePrompt(o, S.plan[i], S.name, S.base, mat)); if (v && str(v.greeting)) r = v; }
          catch (e) { if (!(e && (e.code === "invalid_json" || e.code === "empty_completion"))) throw e; }   // 密钥、网络这类错照常停下，点“继续”接着来
          if (!r && S.stop) throw { code: "cancelled" };
        }
        if (!r) h.log("开场白「" + S.plan[i].label + "」模型两次都没写成，先留在卡的点子里，之后可以在卡里再写");
        S.lineRes[i] = r || { skip: true };
      }
      if (h.tick) h.tick(++step);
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
    const written = S.plan.map((line, i) => ({ line, res: S.lineRes[i] })).filter(w => !w.res.skip);
    const left = (o.aiHow === "pick" ? (S.ideas || []) : []).concat(S.plan.filter((line, i) => S.lineRes[i].skip).map(l => ({ label: l.label, teaser: l.teaser || "", kind: l.kind, note: l.note || "", picked: true })));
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
    let best = null;
    for (const c of cands) for (const t of [c, fixNl(c), fixNl(c).replace(/,\s*([}\]])/g, "$1")]) {
      try { const v = JSON.parse(t); if (v && typeof v === "object" && !Array.isArray(v)) { if (v.description || v.lines || v.ideas || v.writing_style) return v; best = best || v; } break; } catch (e) { }
    }
    if (best) return best;
    throw new Error("没认出来。请让 AI 只用一个 JSON 代码块重新发一次，再整段粘进来。");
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
    const st = str(v.writing_style);
    const names = new Set(o.lines.map(l => l.label).concat(["空白开场"]));
    // 你指定的开场排前面、默认勾上；AI 想的在后面，选了“直接全写”也默认勾上
    const ideas = o.lines.map(l => ({ label: l.label, teaser: "", kind: l.kind, note: l.note, picked: true })).concat(normIdeas(v.ideas, names, o.aiHow === "write"));
    const lib = makeLib(o, book, bookMeta, v, [], ideas, lore, st ? { name: "《" + book + "》", text: st } : null);
    const added = takeLines(lib, v);
    return { lib, styleText: st, added };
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
    // 第一页的开场目录：列出每个开场在第几页、标题和一句话。目录里不带〔〕，不会误触发任何一条线
    const index = bind && lib.opts.index === true;
    if (index) greet.unshift("【开场目录】向右滑动选一个开场，再发出你的第一句话。\n\n" + use.map((x, k) => "第 " + (k + 2) + " 页 · " + x.g.label + (x.g.teaser ? "\n　　" + x.g.teaser : "")).join("\n\n"));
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
    if (bind) notes.push("这张卡有 " + use.length + " 个开场白，每个是一条世界线" + (index ? "，第一页是目录" : "") + "。每个开场白第一行的〔名字〕是触发那条线专属设定的标记，请不要删。");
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
      stat: { blue: wi.filter(e => e.constant).length, green: wi.filter(e => !e.constant).length, bound: bind, index, pages: greet.length }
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
  async function drawLib() {
    const list = await cardList();
    const box = $("csLibList"); box.textContent = ""; freeUrls("lib");
    $("csLibCount").textContent = list.length ? list.length + " 张" : "";
    if (!list.length) { box.append(el("p", "hint", "还没有卡。在上面选一本书做一张，做好的卡都会存在这里，可以换图、修改、导出。")); return; }
    for (const c of list) {
      const d = el("div", "item"), w = el("div", "cscard"), img = el("img"), bd = el("div", "bd");
      img.alt = c.card.name + " 的封面"; thumb(img, c.id, c.card.name, "lib");
      bd.append(el("div", "t", c.card.name));
      const todo = arr(c.ideas).length;
      bd.append(el("div", "s", ["来自《" + c.book + "》", c.src, c.opts.type === "world" ? "世界卡" : "单人卡", writtenN(c) + " 个开场白" + (todo ? "，" + todo + " 个点子待写" : ""), "世界书 " + c.entries.length + " 条", new Date(c.created).toLocaleDateString()].filter(Boolean).join(" · ")));
      const row = el("div", "row"), open = el("button", "small primary", "打开"), png = el("button", "small", "存 PNG"), del = el("button", "small", "删除");
      open.onclick = () => openCard(c.id);
      png.onclick = async () => { png.disabled = true; try { $("csLibMsg").textContent = await fileOut("save", safe(c.card.name) + "_角色卡.png", await cardPng(c, null)); } catch (e) { $("csLibMsg").textContent = "没存成：" + errText(e); } png.disabled = false; };
      del.onclick = async () => {
        if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "确认删除"; return; }
        if (busy === c.id) { $("csLibMsg").textContent = "这张卡正在写开场白，写完再删。"; del.dataset.sure = ""; del.textContent = "删除"; return; }
        del.disabled = true;
        await kvDel(K_CARD + c.id); await kvDel(K_IMG + c.id); await kvDel(K_MAT + c.id); if ($("csCard").dataset.id === c.id) $("csCard").hidden = true; drawLib();
      };
      row.append(open, png, del); bd.append(row); w.append(img, bd); d.append(w); box.append(d);
    }
  }

  /* 卡的详情：换图、改字段、开场白（含点子工坊）、世界书、文风、导出 */
  let openTok = 0, busy = null;          // busy：正在用接口写开场白的那张卡，写的时候这张卡先锁住不让改
  async function openCard(id, keep, note) {    // keep：原地重画（切蓝绿灯、删条目之后），不跳回顶部，展开的条目保持展开
    const tok = ++openTok;
    const box = $("csCard");
    const [lib, styles] = await Promise.all([cardGet(id), styleList()]);     // 要用的东西先读齐，下面一口气画完
    if (tok !== openTok) return;                                             // 期间又点开了别的卡，这次作废
    if (!lib) { box.hidden = true; return; }
    if (!Array.isArray(lib.ideas)) lib.ideas = [];
    const y = window.scrollY, wasOpen = keep ? new Set([...box.querySelectorAll("details[data-k]")].filter(d => d.open).map(d => d.dataset.k)) : new Set();
    box.textContent = ""; box.hidden = false; box.dataset.id = id; freeUrls("card");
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
    const head = el("div", "row fill"), h = el("h2", null, "卡：" + lib.card.name), close = el("button", "small", "收起");
    h.style.flex = "1"; close.style.flex = "0 0 auto"; close.onclick = () => { box.hidden = true; }; head.append(h, close); box.append(head, warn);
    box.append(el("p", "hint", "来自《" + lib.book + "》" + (lib.src ? " · " + lib.src : "") + " · " + (lib.mode === "manual" ? "手动做的" : "接口做的") + "。改完自动保存。"));

    const top = el("div", "cscard"), img = el("img"), bd = el("div", "bd"); img.alt = "封面"; thumb(img, id, lib.card.name, "card");
    const pick = el("input"); pick.type = "file"; pick.accept = "image/*"; pick.hidden = true;
    const chg = el("button", "small", "换图"), clr = el("button", "small", "用默认图"), imsg = el("span", "hint", "");
    chg.onclick = () => pick.click();
    pick.onchange = async () => { const f = pick.files[0]; if (!f) return; try { await kvPut(K_IMG + id, new Blob([await coverPng(f)], { type: "image/png" })); thumb(img, id, lib.card.name, "card"); drawLib(); imsg.textContent = "图换好了。"; } catch (e) { imsg.textContent = "这张图用不了：" + errText(e); } pick.value = ""; };
    clr.onclick = async () => { await kvDel(K_IMG + id); thumb(img, id, lib.card.name, "card"); drawLib(); };
    const r0 = el("div", "row"); r0.append(chg, clr, pick);
    bd.append(field("名字", lib.card.name, 0, v => { lib.card.name = v.trim() || lib.card.name; }), r0, imsg); top.append(img, bd); box.append(top);

    const baseBox = el("details"), bsum = el("summary", null, "基础设定（描述、性格、背景、示例对话、标签）"); baseBox.dataset.k = "base";
    baseBox.append(bsum,
      field("角色描述（description）", lib.card.description, 8, v => { lib.card.description = v; }),
      field("性格 / 基调（personality）", lib.card.personality, 2, v => { lib.card.personality = v; }),
      field("常驻背景（scenario）", lib.card.scenario, 2, v => { lib.card.scenario = v; }),
      field("示例对话（mes_example）", lib.card.mes_example, 4, v => { lib.card.mes_example = v; }),
      field("标签（用逗号隔开）", arr(lib.card.tags).join("，"), 0, v => { lib.card.tags = v.split(/[,，、\s]+/).filter(Boolean).slice(0, 12); }));
    if (lib.card.persona || lib.opts.role === "replace") {
      baseBox.append(field("你的人设（贴到酒馆的 User 设定里）", lib.card.persona, 4, v => { lib.card.persona = v; }));
      const cp = el("button", "small", "复制你的人设"); cp.onclick = async () => { cp.textContent = (await copyText(lib.card.persona || "")) ? "已复制" : "复制失败，长按上面的文字自己复制"; }; baseBox.append(cp);
    }
    box.append(baseBox);

    /* ── 开场白 ── */
    box.append(el("h2", null, "开场白（" + writtenN(lib) + " 个）"));
    if (!lib.card.greetings.some(g => g.kind !== "blank" && str(g.text))) box.append(el("p", "hint", lib.ideas.length ? "还没有写好的开场白。在下面的点子里勾几个让 AI 写。" : "还没有写好的开场白。让 AI 想一批点子，或者自己加一个。"));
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
      if (g.note) d.append(el("p", "hint", (KIND[g.kind] || "设定") + "：" + g.note));
      d.append(field("正文", g.text, 10, v => { g.text = v; }));
      const n = lib.entries.filter(e => e.line === i).length;
      const row = el("div", "row"), rm = el("button", "small", "删掉这个开场白");
      rm.onclick = async () => {
        if (rm.dataset.sure !== "1") { rm.dataset.sure = "1"; rm.textContent = n ? "确认删除（连同它专属的 " + n + " 条设定）" : "确认删除"; return; }
        rm.disabled = true;
        lib.card.greetings.splice(i, 1);
        lib.entries = lib.entries.filter(e => e.line !== i).map(e => (e.line != null && e.line > i) ? Object.assign(e, { line: e.line - 1 }) : e);
        await redraw();
      };
      row.append(el("span", "hint", "专属设定 " + n + " 条"), rm); d.append(row); box.append(d);
    });
    const gRow = el("div", "row fill"), addG = el("button", "small", "＋ 加一个空白的，自己写");
    addG.onclick = async () => {
      addG.disabled = true;
      putGreeting(lib, { label: uniq("我写的开场", namesOf(lib)), kind: "", note: "", teaser: "", text: "" }); await redraw();
    };
    const ixl = el("label", "ckline"), ix = el("input"); ix.type = "checkbox"; ix.checked = lib.opts.index === true;
    ix.onchange = () => { lib.opts.index = ix.checked; save(); };
    ixl.append(ix, el("span", null, "导出时第一页放开场目录"));
    gRow.append(addG); box.append(gRow, ixl);

    /* ── 点子工坊：AI 想的、还没写的开场 ── */
    const wh = el("h2", null, "开场点子（" + lib.ideas.length + " 个待写）"); box.append(wh);
    const wmsg = el("p", "note", note || ""); wmsg.hidden = !note; wmsg.setAttribute("role", "status");
    const say = t => { wmsg.hidden = !t; wmsg.textContent = t || ""; };
    box.append(wmsg);
    const ib = el("div", "list"), cks = [];
    lib.ideas.forEach((d0, i) => {
      const r = el("div", "csidea"), ck = el("input"), bd2 = el("div", "bd"), rm = el("button", "small", "删");
      ck.type = "checkbox"; ck.checked = d0.picked !== false; ck.setAttribute("aria-label", "要写：" + d0.label); cks.push(ck);
      ck.onchange = () => { d0.picked = ck.checked; save(); };
      bd2.append(el("div", "t", d0.label + "（" + (KIND_SHORT[d0.kind] || "原著") + "）"));
      if (d0.teaser) bd2.append(el("div", "tz", d0.teaser));
      if (d0.note) bd2.append(el("div", "tz", d0.note));
      rm.style.flex = "0 0 auto"; rm.setAttribute("aria-label", "删掉点子：" + d0.label);
      rm.onclick = async () => { rm.disabled = true; lib.ideas.splice(i, 1); await redraw(); };
      r.append(ck, bd2, rm); ib.append(r);
    });
    if (!lib.ideas.length) ib.append(el("p", "hint", "没有待写的点子。可以让 AI 再想一批，或者自己加。"));
    box.append(ib);
    const picked = () => lib.ideas.filter(d0 => d0.picked !== false);
    const per = BATCH_N[lib.opts.len] || 4;
    const w1 = el("div", "row fill"), w2 = el("div", "row fill"), w3 = el("div", "row fill");
    const bWriteApi = el("button", "primary", "接口写勾选的"), bWriteCopy = el("button", null, "复制提示词去写");
    const bIdeaApi = el("button", "small", "接口再想 10 个"), bIdeaCopy = el("button", "small", "复制提示词再想");
    const bAll = el("button", "small", "全选 / 全不选"), bOwn = el("button", "small", "＋ 自己加一个点子");
    bAll.hidden = !lib.ideas.length; bWriteApi.hidden = bWriteCopy.hidden = !lib.ideas.length;
    w1.append(bWriteApi, bWriteCopy); w2.append(bIdeaApi, bIdeaCopy); w3.append(bAll, bOwn);
    bAll.onclick = () => { const on = picked().length < lib.ideas.length; lib.ideas.forEach((d0, k) => { d0.picked = on; cks[k].checked = on; }); save(); };
    const needKey = () => { const p = prof(); if (!p || !p.api_base || !p.api_key || !p.model) { say(ERR.nokey || "先到“密钥”里填好模型接口，或者用“复制提示词”的办法。"); return false; } return true; };
    const getMat = async () => { let m = ""; try { m = await kvGet(K_MAT + id); } catch (e) { } return (typeof m === "string" && m) || matFromLib(lib); };
    const lock = on => { for (const c of box.children) if (c !== head && c !== wmsg) c.inert = on; };
    bWriteApi.onclick = async () => {
      const ps = picked(); if (!ps.length) { say("先勾上要写的点子。"); return; }
      if (!needKey()) return;
      if (busy) { say("另一张卡还在写开场白，等它写完再来。"); return; }
      busy = id; lock(true);
      let done = 0, err = null;
      try {
        const mat = await getMat();
        for (const ln of ps) {
          say("正在写 " + (done + 1) + " / " + ps.length + "：" + ln.label + "。写的时候这张卡先锁着，写好一个存一个。");
          const r = parseJson(await apiText(linePrompt(optsOf(lib), ln, lib.book, { description: lib.card.description }, mat)));
          if (!r || !str(r.greeting)) throw { code: "invalid_json" };
          // 中途要是去看了别的卡又回来，页面上已经是新读出来的那份：以库里最新的为准再加，免得互相盖掉
          const cur = tok === openTok ? lib : await cardGet(id); if (!cur) throw new Error("这张卡已经不在了。");
          cur.ideas = arr(cur.ideas); const k = cur.ideas.findIndex(x => x.label === ln.label); if (k >= 0) cur.ideas.splice(k, 1);
          addGreeting(cur, ln, r); cur.rev = revNow(); await cardPut(cur); done++;
        }
      } catch (e) { err = e; }
      busy = null; drawLib();
      if (box.dataset.id === id && !box.hidden) await openCard(id, true, err ? (done ? "写好了 " + done + " 个，" : "") + "后面的没成：" + errText(err) + " 再点一次接着写。" : "写好了 " + done + " 个开场白，在上面。");
    };
    bWriteCopy.onclick = async () => {
      const ps = picked(); if (!ps.length) { say("先勾上要写的点子。"); return; }
      const batch = ps.slice(0, per);
      const ok = await copyText(manualWritePrompt(lib, batch));
      say(ok ? "已复制，这一批写 " + batch.length + " 个：" + batch.map(x => x.label).join("、") + "。发给 AI（接着之前那个对话最好），把回复粘到下面。" + (ps.length > batch.length ? "还剩 " + (ps.length - batch.length) + " 个，粘回来之后再点一次。" : "") : "复制失败，可能是系统不让。");
    };
    bIdeaApi.onclick = async () => {
      if (!needKey()) return;
      if (busy) { say("还在写开场白，等它写完再来。"); return; }
      busy = id; lock(true); say("正在想 10 个新点子…");
      let msg = "";
      try {
        const r = parseJson(await apiText(ideasPrompt(optsOf(lib), lib.book, { description: lib.card.description }, await getMat(), 10, [...namesOf(lib)])));
        const cur = tok === openTok ? lib : await cardGet(id); if (!cur) throw new Error("这张卡已经不在了。");
        cur.ideas = arr(cur.ideas);
        const got = normIdeas(r && r.ideas, namesOf(cur), false); if (!got.length) throw { code: "invalid_json" };
        cur.ideas.push(...got); cur.rev = revNow(); await cardPut(cur);
        msg = "想了 " + got.length + " 个新点子，加在下面了，勾上想要的再写。";
      } catch (e) { msg = "没想成：" + errText(e); }
      busy = null; drawLib();
      if (box.dataset.id === id && !box.hidden) await openCard(id, true, msg);
    };
    bIdeaCopy.onclick = async () => { say((await copyText(manualIdeasPrompt(lib, 10))) ? "已复制。发给 AI，把回复粘到下面。" : "复制失败，可能是系统不让。"); };
    const ownBox = el("div", "csline"); ownBox.hidden = true; ownBox.style.display = "none";
    const on = el("input"); on.type = "text"; on.maxLength = 16; on.placeholder = "名字，比如：雨夜重逢"; on.setAttribute("aria-label", "点子的名字");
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
    const pl = el("label", null, "把 AI 的回复粘到这里（写好的开场白、新想的点子，都认）"), pt = el("textarea"), pb = el("button", "primary small", "粘好了，收进卡里");
    pt.rows = 4; pt.placeholder = "整段粘进来就行"; pl.append(pt);
    pb.onclick = async () => {
      if (!pt.value.trim()) { say("先把 AI 的回复粘进来。"); return; }
      try {
        const v = parseLoose(pt.value);
        const n = takeLines(lib, v);
        const ideas = normIdeas(v.ideas, namesOf(lib), false); lib.ideas.push(...ideas);
        if (!n && !ideas.length) throw new Error("回复里没找到开场白（lines）或点子（ideas）。让 AI 按提示词里的格式重新发一次。");
        const left = picked().length;
        await redraw((n ? "收下了 " + n + " 个开场白。" : "") + (ideas.length ? "加了 " + ideas.length + " 个新点子，勾上想要的再写。" : "") + (n && left ? "还有 " + left + " 个勾着没写，再点一次“复制提示词去写”。" : ""));
      } catch (e) { say(errText(e)); }
    };
    box.append(w1, w2, w3, ownBox, pl, pb);

    /* ── 世界书 ── */
    const st = build(lib, null).stat;
    box.append(el("h2", null, "世界书（" + lib.entries.length + " 条）"));
    box.append(el("p", "hint", "蓝灯每轮都发；绿灯提到触发词才发。" + (st.bound ? "带〔〕的条目绑在对应的开场白上，切换开场白自动换。" : "")));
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
      rm.onclick = async () => { if (rm.dataset.sure !== "1") { rm.dataset.sure = "1"; rm.textContent = "确认删掉"; return; } rm.disabled = true; lib.entries.splice(i, 1); await redraw(); };
      d.append(rm); eb.append(d);
    });
    box.append(eb);

    const sl = el("label", null, "文风"), ss = el("select");
    add2(ss, "", "不带文风"); if (lib.style) add2(ss, "keep", "现在带的：" + lib.style.name);
    for (const s of styles) add2(ss, s.id, "换成文风库里的：" + s.name);
    ss.value = lib.style ? "keep" : "";
    ss.onchange = async () => { if (ss.value === "") lib.style = null; else if (ss.value !== "keep") { const s = styles.find(x => x.id === ss.value); if (s) lib.style = { name: s.name, text: s.text }; } await redraw(); };
    sl.append(ss); box.append(sl);

    /* ── 导出 ── */
    box.append(el("h2", null, "导出"));
    const wn = writtenN(lib);
    const ol = el("label", null, "导出哪些开场白"), os = el("select");
    add2(os, "", wn > 1 ? "整张卡：全部 " + wn + " 个开场白，切换时自动换设定（酒馆用这个）" : "整张卡");
    if (wn > 1) lib.card.greetings.forEach((g, k) => { if (str(g.text)) add2(os, String(k), "只要「" + g.label + "」这一条线（别的软件不认自动切换时用）"); });
    ol.append(os); box.append(ol);
    const only = () => os.value === "" ? null : +os.value;
    const tail = () => only() == null ? "" : "_" + safe(lib.card.greetings[only()].label);
    const msg = el("p", "hint", "");
    const mk = (label, cls, act, fn) => { const b = el("button", cls, label); b.onclick = async () => { b.disabled = true; try { const [n, dta] = await fn(); msg.textContent = (await fileOut(act, n, dta)) || ""; } catch (e) { msg.textContent = "没成：" + errText(e); } b.disabled = false; }; return b; };
    const pngOut = async () => [safe(lib.card.name) + tail() + "_角色卡.png", await cardPng(lib, only())];
    const jsonOut = async () => [safe(lib.card.name) + tail() + "_角色卡.json", JSON.stringify(build(lib, only()).v2, null, 2)];
    const wbOut = async () => [safe(lib.book) + tail() + "_世界书.json", build(lib, only()).wb];
    const r1 = el("div", "row fill"), r2 = el("div", "row fill"), r3 = el("div", "row fill");
    r1.append(mk("PNG 卡存到手机", "primary", "save", pngOut), mk("发送 PNG 卡", null, "share", pngOut));
    r2.append(mk("JSON 卡存到手机", null, "save", jsonOut), mk("发送 JSON 卡", null, "share", jsonOut));
    r3.append(mk("单独的世界书存到手机", null, "save", wbOut), mk("发送世界书", null, "share", wbOut));
    box.append(r1, r2, r3, msg);
    box.append(el("p", "hint", "PNG 卡里已经带着开场白和世界书，酒馆里直接导入这一张图就行；导入时会问要不要导入内嵌的世界书，选是。JSON 卡内容一样，只是没有图。在这里改过之后要重新导出、重新导入才生效。"));
    if (busy === id) { lock(true); say(note || "这张卡正在用接口写东西，写完会自动刷新。"); }
    if (keep) { for (const d of box.querySelectorAll("details[data-k]")) if (wasOpen.has(d.dataset.k)) d.open = true; window.scrollTo(0, y); }
    else if (note) wh.scrollIntoView({ block: "start" });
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
      del.onclick = async () => { if (del.dataset.sure !== "1") { del.dataset.sure = "1"; del.textContent = "确认删除"; return; } del.disabled = true; await kvDel(K_STYLE + s.id); drawStyles(); drawStyleSelect(); };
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
    $("csAiN").onchange = () => { form.aiN = Math.max(0, Math.min(20, Math.round(+$("csAiN").value) || 0)); saveForm(); drawForm(); info(); };
    $("csAiHow").onchange = () => { form.aiHow = $("csAiHow").value; saveForm(); info(); };
    $("csFocus").oninput = () => { form.focus = $("csFocus").value; saveForm(); };
    $("csLen").onchange = () => { form.len = $("csLen").value; saveForm(); };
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
      manualMsg((await copyText(p)) ? "已复制（" + p.length.toLocaleString() + " 字）。去发给 AI" + (full ? "" : "，记得把这本书的 TXT 一起发过去") + "，再把回复粘回来。这一步先出设定和开场点子，开场白正文下一步再写。" : "复制失败，可能是系统不让。");
    };
    $("csCopy").onclick = () => doCopy(false);
    $("csCopyFull").onclick = () => doCopy(true);
    $("csParse").onclick = async () => {
      const o = readForm(), raw = $("csPaste").value;
      const bad = checkForm(o); if (bad) { manualMsg(bad); return; }
      if (!raw.trim()) { manualMsg("先把 AI 的回复粘进来。"); return; }
      try {
        const { lib, styleText, added } = parseManual(raw, o, bookName(), curBook());
        if (!styleText && o.style && o.style !== "auto") { const s = (await styleList()).find(x => x.id === o.style); if (s) lib.style = { name: s.name, text: s.text }; }
        await cardPut(lib);
        if (S.coverFile) { try { await kvPut(K_IMG + lib.id, new Blob([await coverPng(S.coverFile)], { type: "image/png" })); } catch (e) { } }
        if (styleText) await styleUpsert("《" + lib.book + "》", lib.book, styleText);
        $("csPaste").value = "";
        const n = lib.ideas.length;
        manualMsg("第一步好了：" + lib.card.name + " 已存进卡库，世界书 " + lib.entries.length + " 条" + (added ? "，开场白 " + added + " 个" : "") + (n ? "，开场点子 " + n + " 个。接着看下面打开的卡。" : "。"));
        await drawLib(); await drawStyles(); await drawStyleSelect();
        openCard(lib.id, false, n ? "第二步：下面是 " + n + " 个开场点子。勾好想要的，点“复制提示词去写”，在同一个对话里发给 AI，把回复粘回来。一次写 " + (BATCH_N[lib.opts.len] || 4) + " 个，重复几次就写完了。" : "");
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

  window.CS = { readForm, checkForm, calls, finishApi, openCard, build, parseManual, parseLoose, takeLines, manualPrompt, manualWritePrompt, manualIdeasPrompt, basePrompt, ideasPrompt, linePrompt, stylePrompt, drawLib, drawStyles, refresh: () => { drawForm(); } };
  try { init(); } catch (e) { console.error(e); }
})();
