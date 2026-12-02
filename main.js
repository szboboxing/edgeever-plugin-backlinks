/**
 * EdgeEver Backlinks 双链插件
 *
 * 支持 `[[笔记标题]]` 与 `[[笔记标题|显示文本]]` 两种语法，
 * 提供双链插入、反向链接面板、出链解析与光标处跳转。
 */

const PANEL_ID = "backlinks";
const INDEX_KEY = "backlinks.index.v1";
const INDEX_VERSION = 1;
const PAGE_SIZE = 200;
const MAX_INDEX_NOTES = 10000;
const SAVE_DELAY = 800;
const REBUILD_DELAY = 2000;

const asText = (value) => (typeof value === "string" ? value : "");

const normalizeTitle = (value) => asText(value).replace(/\s+/g, " ").trim().toLowerCase();

/** 生成可安全写入 `[[...]]` 的标题，截断到 80 字符避免过长。 */
const safeTitle = (value) => {
  const cleaned = asText(value)
    .replace(/[\[\]]/g, "")
    .replace(/\|/g, "｜")
    .replace(/\s+/g, " ")
    .trim();
  // 截断到第一个换行/句号/感叹号前，或最多 80 字符
  const firstSentence = cleaned.split(/[\n。！!?]|[[\]｜]/)[0].trim();
  return firstSentence.length > 0 ? firstSentence.slice(0, 80) : cleaned.slice(0, 80);
};

const safeAlias = (value) =>
  asText(value)
    .replace(/[\[\]]/g, "")
    .replace(/\|/g, "｜")
    .replace(/[\r\n]+/g, " ")
    .trim();

/** 解析 `[[内部文本]]` 中的目标与别名。`#小节` 仅参与定位前的基础标题解析。 */
function parseLink(inner) {
  const [rawTarget, ...aliasParts] = inner.split("|");
  const target = rawTarget.split("#")[0].replace(/\s+/g, " ").trim();
  return {
    target,
    alias: aliasParts.join("|").trim(),
  };
}

/** 将代码块、行内代码替换为等长空格，避免把示例代码识别成双链。 */
function maskCode(source) {
  return source
    .replace(/```[\s\S]*?```/g, (segment) => " ".repeat(segment.length))
    .replace(/~~~[\s\S]*?~~~/g, (segment) => " ".repeat(segment.length))
    .replace(/`[^`\n]*`/g, (segment) => " ".repeat(segment.length));
}

const NATIVE_LINK_CLASS = "edgeever-note-link";
const MEMO_HREF_PATTERN = /#memo=(memo_[A-Za-z0-9_-]+)/;

function decodeEntities(text) {
  return asText(text)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function plainText(html) {
  return decodeEntities(asText(html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** 提取双链目标：兼容 `[[标题]]` 与 EdgeEver 原生「引用笔记」链接（HTML <a> 与 Markdown 链接）。 */
function extractLinks(markdown) {
  const source = asText(markdown);
  const masked = maskCode(source);
  const links = [];
  const seenTitles = new Set();
  const seenIds = new Set();

  const wiki = /\[\[([^\[\]\n]{1,300})\]\]/g;
  let match = wiki.exec(masked);
  while (match) {
    const inner = source.slice(match.index + 2, match.index + 2 + match[1].length);
    const { target } = parseLink(inner);
    const key = normalizeTitle(target);
    if (key && !seenTitles.has(key)) {
      seenTitles.add(key);
      links.push({ target, base: target });
    }
    match = wiki.exec(masked);
  }

  // Markdown 原生链接 [显示文本](#memo=memo_xxx)
  const mdLink = /\[([^\]]{1,500})\]\(([^)]*)\)/g;
  match = mdLink.exec(masked);
  while (match) {
    const label = asText(match[1]).trim();
    const href = asText(match[2]).trim();
    const memo = href.match(MEMO_HREF_PATTERN);
    if (memo && memo[1]) {
      if (!seenIds.has(memo[1])) {
        seenIds.add(memo[1]);
        links.push({ target: label || memo[1], base: label || memo[1], targetId: memo[1] });
      }
    } else if (label) {
      const key = normalizeTitle(label);
      if (key && !seenTitles.has(key)) {
        seenTitles.add(key);
        links.push({ target: label, base: label });
      }
    }
    match = mdLink.exec(masked);
  }

  const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  match = anchor.exec(masked);
  while (match) {
    const attrs = match[1];
    const hrefMatch = attrs.match(/href\s*=\s*("([^"]*)"|'([^']*)')/i);
    const href = hrefMatch ? hrefMatch[2] || hrefMatch[3] || "" : "";
    const memo = href.match(MEMO_HREF_PATTERN);
    const label = plainText(match[2]);
    if (memo && memo[1]) {
      if (!seenIds.has(memo[1])) {
        seenIds.add(memo[1]);
        links.push({ target: label || memo[1], base: label || memo[1], targetId: memo[1] });
      }
    } else if (label) {
      const key = normalizeTitle(label);
      if (key && !seenTitles.has(key)) {
        seenTitles.add(key);
        links.push({ target: label, base: label });
      }
    }
    match = anchor.exec(masked);
  }
  return links;
}

/** 光标/选区附近的双链目标。返回 { target, alias?, targetId? } 或 null。 */
function findLinkAt(markdown, from, to, selectedText) {
  const source = asText(markdown);
  const start = typeof from === "number" ? from : 0;
  const end = typeof to === "number" && to > start ? to : start;
  const masked = maskCode(source);

  // 1. Wiki-link [[title|alias]]
  const wikiPattern = /\[\[([^\[\]\n]{1,300})\]\]/g;
  let match = wikiPattern.exec(masked);
  while (match) {
    const linkStart = match.index;
    const linkEnd = match.index + match[0].length;
    const cursorInside = start >= linkStart && start <= linkEnd;
    const selectionTouches = end > linkStart && start <= linkEnd;
    if (cursorInside || selectionTouches) {
      return parseLink(source.slice(linkStart + 2, linkEnd - 2));
    }
    match = wikiPattern.exec(masked);
  }

  // 2. Markdown 原生链接 [display](#memo=memo_xxx)
  const mdPattern = /\[([^\]]{1,500})\]\(([^)]*)\)/g;
  match = mdPattern.exec(masked);
  while (match) {
    const linkStart = match.index;
    const linkEnd = match.index + match[0].length;
    const cursorInside = start >= linkStart && start <= linkEnd;
    const selectionTouches = end > linkStart && start <= linkEnd;
    if (cursorInside || selectionTouches) {
      const label = asText(match[1]).trim();
      const href = asText(match[2]).trim();
      const memo = href.match(MEMO_HREF_PATTERN);
      return { target: label, targetId: memo ? memo[1] : null };
    }
    match = mdPattern.exec(masked);
  }

  // 3. 选中的纯文本刚好是 [[xxx]] 或纯标题
  const exactWiki = source.slice(start, end).trim().match(/^\[\[([^\[\]\n]{1,300})\]\]$/);
  if (exactWiki) return parseLink(exactWiki[1]);
  const exactMd = source.slice(start, end).trim().match(/^\[([^\]]{1,500})\]\(([^)]*)\)$/);
  if (exactMd) {
    const label = asText(exactMd[1]).trim();
    const href = asText(exactMd[2]).trim();
    const memo = href.match(MEMO_HREF_PATTERN);
    return { target: label, targetId: memo ? memo[1] : null };
  }

  const selected = asText(selectedText).trim();
  if (selected && !/[\r\n]/.test(selected)) {
    return parseLink(selected.replace(/^\[\[|\]\]$/g, ""));
  }
  return null;
}

const isIndexShape = (value) =>
  Boolean(value) &&
  typeof value === "object" &&
  value.version === INDEX_VERSION &&
  Boolean(value.notes) &&
  typeof value.notes === "object";

function entryForNote(note) {
  return {
    title: asText(note && note.title),
    updatedAt: asText(note && note.updatedAt),
    targets: extractLinks(note && note.contentMarkdown),
  };
}

/** 标题 -> 笔记 ID。同名笔记取最近更新的一篇。 */
function buildTitleLookup(index) {
  const lookup = new Map();
  if (!index || !index.notes) return lookup;
  for (const [noteId, entry] of Object.entries(index.notes)) {
    const key = normalizeTitle(entry && entry.title);
    if (!key) continue;
    const previous = lookup.get(key);
    if (!previous || asText(entry.updatedAt) > asText(previous.updatedAt)) {
      lookup.set(key, { id: noteId, updatedAt: asText(entry.updatedAt) });
    }
  }
  return lookup;
}

function collectBacklinks(index, noteId) {
  const entry = index && index.notes ? index.notes[noteId] : null;
  const key = entry ? normalizeTitle(entry.title) : "";
  if (!key) return [];
  const sources = [];
  for (const [sourceId, sourceEntry] of Object.entries(index.notes)) {
    if (sourceId === noteId) continue;
    const linked = (sourceEntry.targets || []).some(
      (link) => (link.targetId && link.targetId === noteId) || (key && normalizeTitle(link.base) === key),
    );
    if (linked) sources.push({ id: sourceId, updatedAt: asText(sourceEntry.updatedAt) });
  }
  sources.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return sources;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export default {
  activate(context) {
    const disposers = [];
    let index = null;
    let indexDirty = true;
    let buildPromise = null;
    let saveTimer = null;
    let rebuildTimer = null;
    let autoIndex = true;
    let includeSpecial = false;
    let disposed = false;

    const notice = (message) => {
      try {
        context.ui.showNotice(message);
      } catch (_error) {
        // 通知失败不影响主流程
      }
    };

    const warn = (scope, error) => {
      console.warn(`[backlinks] ${scope}`, error);
    };

    const isIndexable = (note) => Boolean(note) && (includeSpecial || note.kind === "text");

    async function readSettings() {
      try {
        const auto = await context.settings.get("auto-index");
        autoIndex = auto === null || auto === undefined ? true : Boolean(auto);
        const special = await context.settings.get("include-special-notes");
        includeSpecial = special === null || special === undefined ? false : Boolean(special);
      } catch (error) {
        warn("读取设置失败", error);
      }
    }

    async function persist() {
      if (!index) return;
      try {
        await context.storage.set(INDEX_KEY, index);
      } catch (error) {
        warn("保存双链索引失败", error);
      }
    }

    function scheduleSave() {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        if (!disposed) void persist();
      }, SAVE_DELAY);
    }

    async function rebuildIndex() {
      if (buildPromise) return buildPromise;
      const task = (async () => {
        const next = { version: INDEX_VERSION, builtAt: Date.now(), notes: {} };
        let offset = 0;
        let pages = 0;
        let count = 0;
        while (pages < 60) {
          pages += 1;
          const page = await context.notes.queryContent({ limit: PAGE_SIZE, offset, sort: "updated-desc" });
          const notes = page && Array.isArray(page.notes) ? page.notes : [];
          for (const note of notes) {
            if (!isIndexable(note)) continue;
            next.notes[note.id] = entryForNote(note);
            count += 1;
            if (count >= MAX_INDEX_NOTES) break;
          }
          if (!page || page.nextOffset === null || page.nextOffset === undefined) break;
          if (count >= MAX_INDEX_NOTES) break;
          offset = page.nextOffset;
        }
        index = next;
        indexDirty = false;
        await persist();
        return index;
      })();
      buildPromise = task.finally(() => {
        buildPromise = null;
      });
      return buildPromise;
    }

    async function ensureIndex(force = false) {
      if (!force && index && !indexDirty) return index;
      if (!force && !index) {
        try {
          const stored = await context.storage.get(INDEX_KEY);
          if (isIndexShape(stored)) {
            index = stored;
            if (!indexDirty) return index;
          }
        } catch (error) {
          warn("读取双链索引失败", error);
        }
      }
      return rebuildIndex();
    }

    function scheduleRebuild(delay = REBUILD_DELAY) {
      indexDirty = true;
      if (!autoIndex) return;
      if (rebuildTimer) clearTimeout(rebuildTimer);
      rebuildTimer = setTimeout(() => {
        rebuildTimer = null;
        if (!disposed) void rebuildIndex().catch((error) => warn("重建双链索引失败", error));
      }, delay);
    }

    function upsertNote(note) {
      if (!index) return;
      if (!isIndexable(note)) {
        if (index.notes[note.id]) {
          delete index.notes[note.id];
          scheduleSave();
        }
        return;
      }
      index.notes[note.id] = entryForNote(note);
      scheduleSave();
    }

    function removeNote(noteId) {
      if (!index || !index.notes[noteId]) return;
      delete index.notes[noteId];
      scheduleSave();
    }

    function resolveNoteId(target, lookup) {
      const key = normalizeTitle(target);
      return key && lookup.has(key) ? lookup.get(key).id : null;
    }

    /** 把任意 memo 相关 ID 规范化为 `memo_<32hex>` 格式，去重、去前缀。 */
    function normalizeMemoId(rawId) {
      const id = asText(rawId).trim();
      if (!id) return "";
      // 去掉 #memo= 前缀
      let clean = id.replace(/^#memo=/, "");
      // 循环剥掉前面所有的 memo_ 前缀，直到剩下标准 32 位 hex UUID
      let bare = clean;
      while (bare.startsWith("memo_")) bare = bare.slice(5);
      // 如果剩下的恰好是 32 位 hex，统一加上 memo_ 前缀
      if (bare.length === 32 && /^[a-fA-F0-9]{32}$/.test(bare)) {
        return `memo_${bare.toLowerCase()}`;
      }
      // 否则保持原来的（非标准）格式
      return clean.startsWith("memo_") ? clean : `memo_${clean}`;
    }

    /** 构造 EdgeEver 原生笔记引用链接。
     *  优先输出 HTML <a class="edgeever-note-link" href="#memo=memo_xxx">
     *  （EdgeEver 富文本 ProseMirror 原生识别此格式），
     *  若插件 API 环境不接受 HTML 则降级为 Markdown [text](#memo=memo_xxx)。 */
    function buildNativeNoteLink(title, noteId, alias) {
      const clean = safeTitle(title);
      const memoId = noteId ? normalizeMemoId(noteId) : "";
      const href = memoId ? `#memo=${memoId}` : "";
      const display = alias || clean;
      if (!href) return `[[${clean}]]`;
      // HTML <a> 内嵌在 Markdown 里，EdgeEver 富文本会把 class="edgeever-note-link" 解析为 ProseMirror link mark
      return `<a class="edgeever-note-link" href="${href}">${display}</a>`;
    }

    async function insertLink(title, noteId, anchor) {
      const clean = safeTitle(title);
      if (!clean) {
        notice("该笔记没有可作为双链的标题。");
        return false;
      }
      let from = anchor && typeof anchor.from === "number" ? anchor.from : null;
      let to = anchor && typeof anchor.to === "number" ? anchor.to : null;
      let alias = anchor && anchor.empty === false ? safeAlias(anchor.selectedText) : "";
      let selection = null;
      try {
        selection = await context.editor.getSelection();
      } catch (_error) {
        selection = null;
      }
      if (selection) {
        from = selection.from;
        to = selection.to;
        alias = selection.empty ? "" : safeAlias(selection.text);
      }
      const linkText = buildNativeNoteLink(clean, noteId, alias);

      // 检查编辑器范围是否合法
      let contentLen = Infinity;
      let currentNoteId = null;
      try {
        if (selection && selection.noteId) {
          currentNoteId = selection.noteId;
          const note = await context.notes.get(selection.noteId);
          contentLen = asText(note.contentMarkdown).length;
        } else if (anchor && anchor.noteId) {
          currentNoteId = anchor.noteId;
          const note = await context.notes.get(anchor.noteId);
          contentLen = asText(note.contentMarkdown).length;
        }
      } catch (_error) {
        // 忽略
      }

      const rangeValid = typeof from === "number" && typeof to === "number" &&
        from >= 0 && to >= from && from <= contentLen && to <= contentLen;

      if (rangeValid) {
        try {
          await context.editor.editMarkdown([{ from, to, insert: linkText }]);
          notice(`已插入双链：${linkText}`);
          return true;
        } catch (error) {
          warn("编辑器范围写入失败，尝试追加到笔记末尾", error);
        }
      }

      // Fallback：追加到笔记末尾
      const sourceId = currentNoteId || (selection && selection.noteId) || (anchor && anchor.noteId);
      if (sourceId) {
        const ok = await appendLinkToNote(sourceId, noteId, clean);
        if (ok) {
          notice(`编辑器范围无效，已把 ${linkText} 追加到笔记末尾。`);
          return true;
        }
      } else {
        notice("无法确定目标笔记，请先打开一篇笔记再插入双链。");
      }
      return false;
    }

    /** 无编辑器时：向指定笔记末尾追加一条 EdgeEver 原生 Markdown 笔记引用链接。 */
    async function appendLinkToNote(sourceId, targetId, targetTitle) {
      const clean = safeTitle(targetTitle);
      if (!clean) {
        notice("目标笔记没有可用作双链的标题。");
        return false;
      }
      try {
        const note = await context.notes.get(sourceId);
        if (note.kind && note.kind !== "text") {
          notice("只能向普通文本笔记追加双链。");
          return false;
        }
        const content = asText(note.contentMarkdown);
        const prefix = content.length === 0 ? "" : content.endsWith("\n") ? "\n" : "\n\n";
        const link = buildNativeNoteLink(clean, targetId);
        await context.notes.editMarkdown(sourceId, {
          expectedRevision: note.revision,
          expectedContentHash: note.contentHash,
          edits: [{ from: content.length, to: content.length, insert: `${prefix}${link}\n` }],
        });
        notice(`已把 ${link} 追加到「${asText(note.title) || "无标题笔记"}」`);
        return true;
      } catch (error) {
        warn("追加双链失败", error);
        notice("写入失败，请稍后重试。");
        return false;
      }
    }

    function mountInsertPanel(container, state, requestClose, shell) {
      const anchor = state && typeof state.anchor === "object" && state.anchor ? state.anchor : null;
      const root = element("div", "ever-bl");
      const search = document.createElement("input");
      search.type = "search";
      search.className = "ever-bl-search";
      search.placeholder = "搜索笔记标题…";
      const status = element("p", "ever-bl-empty", "正在读取笔记…");
      const list = element("div", "ever-bl-list");
      root.append(search, status, list);
      container.append(root);

      let target = null;
      let step = anchor ? "insert" : "target";
      let requestId = 0;
      let timer = null;

      function applyShell() {
        const description = anchor
          ? "选择一篇笔记，把 [[标题]] 插入到当前光标。"
          : step === "target"
            ? "第一步：选择要链接的目标笔记。"
            : `第二步：选择要写入 [[${asText(target && target.title)}]] 的笔记。`;
        try {
          shell.set({ header: { title: "插入双链", description } });
        } catch (_error) {
          // 宿主没有 chrome 适配器时忽略
        }
      }

      async function choose(note) {
        if (anchor) {
          const inserted = await insertLink(note.title, note.id, anchor);
          if (inserted) await requestClose();
          return;
        }
        if (step === "target") {
          target = note;
          step = "source";
          applyShell();
          search.value = "";
          await render("");
          return;
        }
        const appended = await appendLinkToNote(note.id, target ? target.id : "", target ? target.title : "");
        if (appended) await requestClose();
      }

      async function render(keyword) {
        const current = ++requestId;
        status.textContent = "正在搜索…";
        try {
          const result = await context.notes.query({ text: keyword || undefined, limit: 50, sort: "updated-desc" });
          if (current !== requestId) return;
          const notes = (result.notes || []).filter((note) => {
            if (!safeTitle(note.title)) return false;
            if (step === "source") return (!note.kind || note.kind === "text") && (!target || note.id !== target.id);
            return true;
          });
          list.replaceChildren();
          status.textContent = notes.length ? "" : "没有找到可用笔记。";
          for (const note of notes) {
            const button = element("button", "ever-bl-item");
            button.type = "button";
            button.append(element("span", "ever-bl-item-title", asText(note.title)));
            const meta = note.kind && note.kind !== "text" ? "特殊笔记" : asText(note.excerpt);
            if (meta) button.append(element("span", "ever-bl-item-meta", meta));
            button.addEventListener("click", () => {
              void choose(note);
            });
            list.append(button);
          }
        } catch (error) {
          if (current !== requestId) return;
          warn("搜索笔记失败", error);
          status.textContent = "搜索失败，请重试。";
        }
      }

      search.addEventListener("input", () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          void render(search.value.trim());
        }, 200);
      });

      applyShell();
      void render("");
      return () => {
        if (timer) clearTimeout(timer);
        root.remove();
      };
    }

    function mountViewPanel(container, state, requestClose, shell) {
      const root = element("div", "ever-bl");
      const body = element("div", "ever-bl-body");
      root.append(body);
      container.append(root);

      let noteId = state && typeof state.noteId === "string" ? state.noteId : "";
      let noteTitle = "";
      let requestId = 0;
      let timer = null;

      async function openNote(id) {
        try {
          await context.ui.openNote(id);
          await requestClose();
        } catch (error) {
          warn("打开笔记失败", error);
          notice("打开笔记失败，请重试。");
        }
      }

      function renderSection(heading, items, emptyText) {
        const section = element("section", "ever-bl-section");
        section.append(element("h3", "ever-bl-heading", heading));
        if (!items.length) {
          section.append(element("p", "ever-bl-empty", emptyText));
          return section;
        }
        const list = element("div", "ever-bl-list");
        for (const item of items) {
          const button = element("button", "ever-bl-item");
          button.type = "button";
          button.append(element("span", "ever-bl-item-title", item.title));
          if (item.meta) button.append(element("span", "ever-bl-item-meta", item.meta));
          if (item.noteId) {
            button.addEventListener("click", () => {
              void openNote(item.noteId);
            });
          } else {
            button.disabled = true;
          }
          list.append(button);
        }
        section.append(list);
        return section;
      }

      function applyShell() {
        const actions = noteId
          ? [{ id: "switch-note", label: "切换笔记" }, { id: "refresh", label: "重建索引" }]
          : [{ id: "refresh", label: "重建索引" }];
        const description = noteId ? noteTitle || "无标题笔记" : "选择一篇笔记，查看反向链接与出链";
        try {
          shell.set({ header: { title: "双链", description, actions }, onAction: handleAction });
        } catch (_error) {
          // 宿主没有 chrome 适配器时忽略
        }
      }

      function handleAction(actionId) {
        if (actionId === "switch-note") {
          void showPicker();
          return;
        }
        if (actionId !== "refresh") return;
        void (async () => {
          try {
            await ensureIndex(true);
            if (noteId) await render();
            else await showPicker();
            notice("双链索引已更新。");
          } catch (error) {
            warn("重建双链索引失败", error);
          }
        })();
      }

      async function showPicker() {
        noteId = "";
        noteTitle = "";
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        applyShell();
        body.replaceChildren();
        const search = document.createElement("input");
        search.type = "search";
        search.className = "ever-bl-search";
        search.placeholder = "搜索笔记标题…";
        const status = element("p", "ever-bl-empty", "正在读取笔记…");
        const list = element("div", "ever-bl-list");
        body.append(search, status, list);

        async function load(keyword) {
          const current = ++requestId;
          status.textContent = "正在搜索…";
          try {
            const result = await context.notes.query({ text: keyword || undefined, limit: 50, sort: "updated-desc" });
            if (current !== requestId) return;
            const notes = (result.notes || []).filter((note) => note.id);
            list.replaceChildren();
            status.textContent = notes.length ? "" : "没有找到笔记。";
            for (const note of notes) {
              const button = element("button", "ever-bl-item");
              button.type = "button";
              button.append(element("span", "ever-bl-item-title", asText(note.title) || "无标题笔记"));
              if (note.excerpt) button.append(element("span", "ever-bl-item-meta", asText(note.excerpt)));
              button.addEventListener("click", () => {
                noteId = note.id;
                noteTitle = asText(note.title) || "无标题笔记";
                applyShell();
                void render();
              });
              list.append(button);
            }
          } catch (error) {
            if (current !== requestId) return;
            warn("搜索笔记失败", error);
            status.textContent = "读取笔记失败，请重试。";
          }
        }

        search.addEventListener("input", () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            void load(search.value.trim());
          }, 200);
        });
        void load("");
      }

      async function render() {
        if (!noteId) {
          await showPicker();
          return;
        }
        body.replaceChildren(element("p", "ever-bl-empty", "正在读取双链索引…"));
        let data = null;
        try {
          data = await ensureIndex();
        } catch (error) {
          warn("加载双链索引失败", error);
          body.replaceChildren(element("p", "ever-bl-empty", "索引读取失败，请稍后重试。"));
          return;
        }
        if (!data) return;
        const lookup = buildTitleLookup(data);
        const entry = data.notes[noteId] || null;
        const backlinks = collectBacklinks(data, noteId);
        const outgoing = entry ? entry.targets || [] : [];

        const summary = element("div", "ever-bl-summary");
        summary.append(element("span", "ever-bl-badge", `${backlinks.length} 条反向链接`));
        summary.append(element("span", "ever-bl-badge", `${outgoing.length} 条出链`));

        const backlinkItems = backlinks.map((source) => {
          const sourceEntry = data.notes[source.id] || {};
          const title = asText(sourceEntry.title) || "无标题笔记";
          return {
            noteId: source.id,
            title,
            meta: asText(sourceEntry.updatedAt) ? `更新于 ${sourceEntry.updatedAt.slice(0, 10)}` : "",
          };
        });

        const outgoingItems = outgoing.map((link) => {
          const targetId = link.targetId || resolveNoteId(link.base, lookup);
          const targetEntry = targetId ? data.notes[targetId] : null;
          if (targetId) {
            return {
              noteId: targetId,
              title: targetEntry ? asText(targetEntry.title) || link.target : link.target,
              meta: targetEntry ? "已链接" : "已链接（未在索引中）",
            };
          }
          return {
            noteId: null,
            title: link.target,
            meta: "未找到同名笔记",
          };
        });

        body.replaceChildren(
          summary,
          renderSection("反向链接", backlinkItems, "还没有其他笔记链接到本篇。"),
          renderSection("出链", outgoingItems, "本篇还没有使用 [[双链]]。"),
        );
      }

      void (async () => {
        if (!noteId) {
          try {
            const selection = await context.editor.getSelection();
            if (selection) noteId = selection.noteId;
          } catch (_error) {
            noteId = "";
          }
        }
        if (!noteId) {
          await showPicker();
          return;
        }
        try {
          const note = await context.notes.get(noteId);
          noteTitle = asText(note && note.title) || "无标题笔记";
        } catch (_error) {
          noteTitle = "无标题笔记";
        }
        applyShell();
        await render();
      })();

      return () => {
        if (timer) clearTimeout(timer);
        root.remove();
      };
    }

    disposers.push(
      context.ui.panels.register({
        id: PANEL_ID,
        title: "双链",
        purpose: "dashboard",
        presentation: "dialog",
        mount(container, mountContext) {
          const state = mountContext && mountContext.state && typeof mountContext.state === "object" ? mountContext.state : {};
          if (state.mode === "insert") {
            return mountInsertPanel(container, state, mountContext.requestClose, mountContext.shell);
          }
          return mountViewPanel(container, state, mountContext.requestClose, mountContext.shell);
        },
      }),
    );

    disposers.push(
      context.commands.register({
        id: "backlinks-insert",
        title: "插入双链",
        async run() {
          let selection = null;
          try {
            selection = await context.editor.getSelection();
          } catch (_error) {
            selection = null;
          }
          const anchor = selection
            ? {
                noteId: selection.noteId,
                from: selection.from,
                to: selection.to,
                empty: selection.empty,
                selectedText: selection.text,
              }
            : null;
          await context.ui.panels.open(PANEL_ID, { state: { mode: "insert", anchor } });
        },
      }),
    );

    disposers.push(
      context.commands.register({
        id: "backlinks-show",
        title: "查看当前笔记的双链",
        async run() {
          let selection = null;
          try {
            selection = await context.editor.getSelection();
          } catch (_error) {
            selection = null;
          }
          await context.ui.panels.open(PANEL_ID, {
            state: { mode: "view", noteId: selection ? selection.noteId : "" },
          });
        },
      }),
    );

    disposers.push(
      context.commands.register({
        id: "backlinks-open-at-cursor",
        title: "打开光标处的双链",
        async run() {
          let selection = null;
          try {
            selection = await context.editor.getSelection();
          } catch (_error) {
            selection = null;
          }
          if (!selection) {
            notice("请先打开一篇笔记。");
            return;
          }
          const link = findLinkAt(selection.contentMarkdown, selection.from, selection.to, selection.text);
          if (!link || !link.target) {
            notice("光标附近没有双链，或选区不是笔记标题。");
            return;
          }
          let targetId = link.targetId || null;
          if (!targetId) {
            let data = null;
            try {
              data = await ensureIndex();
            } catch (error) {
              warn("加载双链索引失败", error);
              notice("双链索引读取失败，请稍后重试。");
              return;
            }
            targetId = resolveNoteId(link.target, buildTitleLookup(data));
          }
          if (!targetId) {
            notice(`未找到标题为「${link.target}」的笔记。`);
            return;
          }
          await context.ui.openNote(targetId);
        },
      }),
    );

    disposers.push(
      context.commands.register({
        id: "backlinks-rebuild",
        title: "重建双链索引",
        async run() {
          try {
            const data = await rebuildIndex();
            notice(`双链索引已重建，共索引 ${Object.keys(data.notes).length} 篇笔记。`);
          } catch (error) {
            warn("重建双链索引失败", error);
            notice("重建双链索引失败，请重试。");
          }
        },
      }),
    );

    disposers.push(
      context.events.on("note.created", ({ note }) => {
        upsertNote(note);
      }),
    );
    disposers.push(
      context.events.on("note.updated", ({ note }) => {
        upsertNote(note);
      }),
    );
    disposers.push(
      context.events.on("note.deleted", ({ noteId }) => {
        removeNote(noteId);
      }),
    );
    disposers.push(
      context.events.on("workspace.synced", (payload) => {
        if (payload && (payload.bootstrapped || payload.changed > 0)) scheduleRebuild();
        else indexDirty = true;
      }),
    );
    disposers.push(
      context.events.on("settings.changed", ({ key }) => {
        void (async () => {
          await readSettings();
          if (key === "include-special-notes") {
            indexDirty = true;
            if (autoIndex) scheduleRebuild(300);
          } else if (key === "auto-index" && autoIndex) {
            scheduleRebuild(300);
          }
        })();
      }),
    );

    void readSettings().then(() => {
      if (autoIndex) {
        void ensureIndex().catch((error) => warn("初始化双链索引失败", error));
      }
    });

    return () => {
      disposed = true;
      if (saveTimer) clearTimeout(saveTimer);
      if (rebuildTimer) clearTimeout(rebuildTimer);
      for (const dispose of disposers) {
        try {
          dispose();
        } catch (error) {
          warn("清理注册失败", error);
        }
      }
    };
  },
};
