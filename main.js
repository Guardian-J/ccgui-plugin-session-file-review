// 会话改动审查 — CC GUI 插件（Tier-1 单文件 ESM）
// 约束：不能 import 任何模块，不能用 JSX；组件用 ctx.react.createElement 构建。
//
// 数据来源：ctx.hooks.registerTurnHooks().onRuntimeEvent 的 file-changed 事件
// （引擎报告的编辑类工具调用），按会话归档到插件存储。同一文件的每次编辑各记
// 一条（时间 + 改动预览），不合并、不覆盖。只记录，不改动文件；本插件不调用
// git 或其他外部命令。

const STORAGE_KEY = "session-file-review.records.v1";
const SESSION_SEPARATOR = "\u001f";
const MAX_SESSIONS = 100;
const MAX_FILES_PER_SESSION = 500;
const MAX_EDITS_PER_FILE = 100;
const MAX_SEEN_EVENTS = 1000;
const MAX_PENDING_EVENTS = 500;
const MAX_PREVIEW_CHARS = 9000;
// 逐次记录后预览总量远大于按文件合并时（实测两周约 160 万字符）。
const MAX_TOTAL_PREVIEW_CHARS = 4 * 1024 * 1024;

const FILE_CHANGES = { created: true, modified: true, deleted: true, touched: true };

const STYLES = `
.sfr-root{display:flex;flex-direction:column;height:100%;min-height:0;font-size:12px;line-height:1.45;color:var(--color-text-primary);background:var(--color-background-primary-default);}
.sfr-header{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border-bottom:1px solid var(--color-separator-border);}
.sfr-title-row{display:flex;align-items:center;justify-content:space-between;gap:8px;}
.sfr-title{font-weight:600;font-size:13px;}
.sfr-meta{color:var(--color-text-tertiary);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.sfr-btn{appearance:none;border:1px solid var(--color-separator-border);background:var(--color-background-secondary-default);color:var(--color-text-primary);border-radius:6px;padding:3px 8px;font-size:11px;line-height:1.5;cursor:pointer;}
.sfr-btn:hover:not(:disabled){background:var(--color-background-secondary-hover);}
.sfr-btn:disabled{opacity:.5;cursor:default;}
.sfr-btn-ghost{border-color:transparent;background:transparent;color:var(--color-text-secondary);}
.sfr-btn-ghost:hover:not(:disabled){background:var(--color-background-primary-hover);color:var(--color-text-primary);}
.sfr-select{max-width:100%;border:1px solid var(--color-separator-border);background:var(--color-background-secondary-default);color:var(--color-text-primary);border-radius:6px;font-size:11px;padding:3px 6px;}
.sfr-hint{color:var(--color-text-tertiary);font-size:11px;line-height:1.5;}
.sfr-list{flex:1;min-height:0;overflow-y:auto;}
.sfr-row{display:flex;flex-direction:column;gap:4px;width:100%;text-align:left;padding:7px 12px;border-bottom:1px solid var(--color-separator-border);cursor:pointer;}
.sfr-row:hover{background:var(--color-background-primary-hover);}
.sfr-row:focus-visible{outline:1px solid var(--color-accent-500);outline-offset:-1px;}
.sfr-row-main{display:flex;align-items:flex-start;gap:6px;min-width:0;}
.sfr-path{flex:1;min-width:0;color:var(--color-text-primary);font-family:var(--font-mono);font-size:11px;white-space:normal;overflow-wrap:anywhere;}
.sfr-row-sub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
.sfr-badge{display:inline-flex;align-items:center;border-radius:4px;padding:0 4px;font-size:10px;line-height:16px;background:var(--color-background-secondary-default);color:var(--color-text-secondary);white-space:nowrap;}
.sfr-empty{padding:24px 16px;color:var(--color-text-tertiary);line-height:1.6;font-size:12px;}
.sfr-modal-backdrop{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.45);}
.sfr-modal{display:flex;flex-direction:column;width:min(960px,100%);max-height:min(80vh,760px);border:1px solid var(--color-separator-border);border-radius:10px;background:var(--color-background-primary-default);box-shadow:0 16px 48px rgba(0,0,0,.35);overflow:hidden;}
.sfr-modal-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--color-separator-border);}
.sfr-modal-title{flex:1;min-width:0;font-family:var(--font-mono);font-size:12px;overflow-wrap:anywhere;}
.sfr-modal-body{flex:1;min-height:0;overflow:auto;margin:0;}
.sfr-modal-note{display:block;padding:8px 12px;border-bottom:1px solid var(--color-separator-border);}
.sfr-edit{border-bottom:1px solid var(--color-separator-border);}
.sfr-edit:last-child{border-bottom:none;}
.sfr-edit-head{display:flex;align-items:center;gap:6px;padding:6px 12px;cursor:pointer;user-select:none;list-style:none;font-size:11px;color:var(--color-text-secondary);}
.sfr-edit-head::-webkit-details-marker{display:none;}
.sfr-edit-head::before{content:"▸";color:var(--color-text-tertiary);font-size:10px;width:10px;flex-shrink:0;}
.sfr-edit[open] > .sfr-edit-head::before{content:"▾";}
.sfr-edit-head:hover{background:var(--color-background-primary-hover);}
.sfr-preview{margin:0;padding:8px 12px;font-family:var(--font-mono);font-size:11px;line-height:1.45;white-space:pre;color:var(--color-text-secondary);}
.sfr-preview-add{color:var(--color-status-lime-text);}
.sfr-preview-del{color:var(--color-text-error-primary);}
.sfr-preview-meta{color:var(--color-text-tertiary);}
.sfr-preview-hunk{color:var(--color-accent-500);}
.sfr-tab-glyph{display:inline-flex;align-items:center;gap:4px;width:auto!important;height:auto!important;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;}
`;

function normalizePath(value) {
  return String(value).replace(/\\/g, "/");
}

function trimTrailingSlash(value) {
  const normalized = normalizePath(value);
  return normalized.replace(/\/+$/, "") || normalized;
}

function isWindowsPath(value) {
  return /^[a-zA-Z]:\//.test(normalizePath(value));
}

function pathKey(value) {
  const normalized = trimTrailingSlash(value);
  return isWindowsPath(normalized) ? normalized.toLowerCase() : normalized;
}

function samePath(left, right) {
  return pathKey(left) === pathKey(right);
}

function sessionKey(workspacePath, engine, sessionId) {
  return [pathKey(workspacePath), String(engine), String(sessionId)].join(SESSION_SEPARATOR);
}

// 同一天只显示时分；跨天补上月日（一个会话常常横跨多天，只看时分会误读）。
function formatClock(iso, withSeconds = false) {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  try {
    return date.toLocaleTimeString([], {
      ...(sameDay ? {} : { month: "2-digit", day: "2-digit" }),
      hour: "2-digit",
      minute: "2-digit",
      ...(withSeconds ? { second: "2-digit" } : {}),
    });
  } catch {
    return date.toISOString().slice(sameDay ? 11 : 5, withSeconds ? 19 : 16);
  }
}

function shortId(sessionId) {
  const text = String(sessionId || "");
  return text.length > 8 ? `${text.slice(0, 8)}…` : text || "—";
}

function sessionName(session) {
  const title = typeof session.title === "string" ? session.title.trim() : "";
  return title || shortId(session.sessionId);
}

function mergeChange(previous, next) {
  const incoming = FILE_CHANGES[next] ? next : "touched";
  if (incoming === "touched") return FILE_CHANGES[previous] ? previous : "touched";
  if (!previous || previous === "touched") return incoming;
  return incoming;
}

function changeLabel(change) {
  if (change === "created") return "创建";
  if (change === "modified") return "修改";
  if (change === "deleted") return "删除";
  return "触碰";
}

function previewLineClass(line) {
  if (/^(diff --git|index |--- |\+\+\+ )/.test(line)) return "sfr-preview-meta";
  if (line.startsWith("@@")) return "sfr-preview-hunk";
  if (line.startsWith("+")) return "sfr-preview-add";
  if (line.startsWith("-")) return "sfr-preview-del";
  return "";
}

/** 把一条文件记录归一成「逐次编辑」结构。旧结构只存了最后一次编辑的 preview
 *  （更早的被覆盖，找不回来），这里折成一条编辑，保证每个文件至少有一条。 */
function restoreFile(raw) {
  const path = normalizePath(raw.path);
  const change = FILE_CHANGES[raw.change] ? raw.change : "touched";
  const legacy =
    typeof raw.preview === "string" && raw.preview
      ? [{ at: raw.lastAt, change, preview: raw.preview }]
      : [{ at: raw.lastAt ?? raw.firstAt, change }];
  const edits = (Array.isArray(raw.edits) ? raw.edits : legacy)
    .map((edit) =>
      edit && typeof edit === "object" && typeof edit.at === "string" && Number.isFinite(Date.parse(edit.at))
        ? {
            at: edit.at,
            change: FILE_CHANGES[edit.change] ? edit.change : "touched",
            ...(typeof edit.preview === "string" && edit.preview
              ? { preview: edit.preview.slice(0, MAX_PREVIEW_CHARS) }
              : {}),
          }
        : null,
    )
    .filter(Boolean)
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
  if (!edits.length) return null;
  const overflow = raw.overflow === true || edits.length > MAX_EDITS_PER_FILE;
  const kept = overflow ? edits.slice(-MAX_EDITS_PER_FILE) : edits;
  return {
    path,
    change,
    firstAt: Date.parse(raw.firstAt) < Date.parse(kept[0].at) ? raw.firstAt : kept[0].at,
    lastAt: kept[kept.length - 1].at,
    ...(overflow ? { overflow: true } : {}),
    edits: kept,
  };
}

function sanitizeRecords(raw) {
  const records = { version: 2, sessions: {} };
  if (!raw || typeof raw !== "object" || !raw.sessions || typeof raw.sessions !== "object") return records;
  for (const session of Object.values(raw.sessions)) {
    if (!session || typeof session !== "object") continue;
    const workspacePath = typeof session.workspacePath === "string" ? trimTrailingSlash(session.workspacePath) : "";
    const engine = typeof session.engine === "string" ? session.engine : "";
    const sessionId = typeof session.sessionId === "string" ? session.sessionId : "";
    if (!workspacePath || !engine || !sessionId) continue;
    const files = {};
    if (session.files && typeof session.files === "object") {
      for (const file of Object.values(session.files)) {
        if (!file || typeof file !== "object" || typeof file.path !== "string" || !file.path) continue;
        const restored = restoreFile(file);
        if (restored) files[restored.path] = restored;
      }
    }
    records.sessions[sessionKey(workspacePath, engine, sessionId)] = {
      workspacePath,
      engine,
      sessionId,
      title: typeof session.title === "string" ? session.title : "",
      updatedAt: Number.isFinite(session.updatedAt) ? session.updatedAt : 0,
      files,
    };
  }
  return records;
}

export default function activate(ctx) {
  const { createElement: h, useEffect, useState } = ctx.react;

  ctx.theme.injectCss(STYLES);

  let data = { version: 2, sessions: {} };
  let active = { engine: null, sessionId: null };
  let loaded = false;
  let disposed = false;
  let persistTimer = null;
  let writeChain = Promise.resolve();

  const listeners = new Set();
  const pendingEvents = [];
  const runSessions = new Map();
  const seenEventIds = new Set();

  function notify() {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[session-file-review] listener failed", error);
      }
    }
  }

  function prunePreviews() {
    const entries = [];
    let total = 0;
    for (const session of Object.values(data.sessions)) {
      for (const file of Object.values(session.files)) {
        for (const edit of file.edits) {
          if (!edit.preview) continue;
          total += edit.preview.length;
          entries.push(edit);
        }
      }
    }
    if (total <= MAX_TOTAL_PREVIEW_CHARS) return;
    entries.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
    for (const edit of entries) {
      if (total <= MAX_TOTAL_PREVIEW_CHARS) break;
      total -= edit.preview.length;
      delete edit.preview;
    }
  }

  function save() {
    prunePreviews();
    const snapshot = JSON.parse(JSON.stringify(data));
    writeChain = writeChain
      .then(() => ctx.storage.set(STORAGE_KEY, snapshot))
      .catch((error) => console.error("[session-file-review] failed to save records", error));
    return writeChain;
  }

  function schedulePersist() {
    if (persistTimer !== null) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void save();
    }, 400);
  }

  function pruneFiles(session) {
    const files = Object.entries(session.files);
    if (files.length <= MAX_FILES_PER_SESSION) return;
    files.sort((left, right) => Date.parse(right[1].lastAt) - Date.parse(left[1].lastAt));
    for (const [path] of files.slice(MAX_FILES_PER_SESSION)) delete session.files[path];
  }

  function pruneSessions() {
    const sessions = Object.entries(data.sessions);
    if (sessions.length > MAX_SESSIONS) {
      sessions.sort((left, right) => right[1].updatedAt - left[1].updatedAt);
      for (const [key] of sessions.slice(MAX_SESSIONS)) delete data.sessions[key];
    }
    for (const session of Object.values(data.sessions)) pruneFiles(session);
  }

  // SDK 0.3.27 不向插件暴露会话标题（session://activated 只有 engine/sessionId）。
  // 退而从宿主页签条读：data-tab-key 是 `engine/sessionId`，标题在
  // data-native-tooltip / title / 页签文字里。取到就持久化。
  function harvestSessionTitles() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return false;
    const titles = new Map();
    for (const node of document.querySelectorAll("[data-tab-key]")) {
      const tabKey = node.getAttribute("data-tab-key") || "";
      const match = /^([^:/]+)\/(.+)$/.exec(tabKey);
      if (!match) continue;
      const labelNode = node.querySelector('[role="tab"] span.truncate');
      const label = (
        node.getAttribute("data-native-tooltip") ||
        node.getAttribute("title") ||
        (labelNode ? labelNode.textContent : "") ||
        ""
      ).trim();
      if (label) titles.set(`${match[1]}/${match[2]}`, label);
    }
    if (!titles.size) return false;
    let changed = false;
    for (const session of Object.values(data.sessions)) {
      const title = titles.get(`${session.engine}/${session.sessionId}`);
      if (!title || title === session.title) continue;
      session.title = title;
      changed = true;
    }
    if (changed) schedulePersist();
    return changed;
  }

  function applyFileEvent(event) {
    if (!event || typeof event !== "object" || event.kind !== "file-changed") return;
    const eventId = typeof event.eventId === "string" ? event.eventId : "";
    if (eventId) {
      if (seenEventIds.has(eventId)) return;
      seenEventIds.add(eventId);
      if (seenEventIds.size > MAX_SEEN_EVENTS) {
        const oldest = seenEventIds.values().next().value;
        seenEventIds.delete(oldest);
      }
    }

    let engine = typeof event.engine === "string" ? event.engine : "";
    let sessionId = typeof event.sessionId === "string" && event.sessionId ? event.sessionId : null;
    let workspacePath = typeof event.workspacePath === "string" ? event.workspacePath : "";
    const path = typeof event.path === "string" ? event.path.trim() : "";
    if (!path) return;

    if (!sessionId && typeof event.runId === "string") {
      const turn = runSessions.get(event.runId);
      if (turn) {
        sessionId = turn.sessionId;
        engine = engine || turn.engine;
        workspacePath = workspacePath || turn.workspacePath;
      }
    }
    if (!engine || !sessionId || !workspacePath) return;
    if (typeof event.runId === "string" && runSessions.has(event.runId)) {
      runSessions.get(event.runId).sessionId = sessionId;
    }

    const filePath = normalizePath(path);
    const normalizedWorkspace = trimTrailingSlash(workspacePath);
    const key = sessionKey(normalizedWorkspace, engine, sessionId);
    let session = data.sessions[key];
    if (!session) {
      session = { workspacePath: normalizedWorkspace, engine, sessionId, title: "", updatedAt: 0, files: {} };
      data.sessions[key] = session;
    }

    const occurredAt =
      typeof event.occurredAt === "string" && Number.isFinite(Date.parse(event.occurredAt))
        ? event.occurredAt
        : new Date().toISOString();
    const occurredMs = Date.parse(occurredAt);
    const file = session.files[filePath] || {
      path: filePath,
      change: "touched",
      firstAt: occurredAt,
      lastAt: occurredAt,
      edits: [],
    };
    const change = FILE_CHANGES[event.change] ? event.change : "touched";
    const entry = {
      at: occurredAt,
      change,
      ...(typeof event.preview === "string" && event.preview
        ? { preview: event.preview.slice(0, MAX_PREVIEW_CHARS) }
        : {}),
    };
    // 事件到达时宿主已盖上 occurredAt，正常按时间递增；乱序时按时间插回原位。
    const edits = file.edits;
    const next = edits.findIndex((edit) => Date.parse(edit.at) > occurredMs);
    if (next === -1) edits.push(entry);
    else edits.splice(next, 0, entry);
    if (edits.length > MAX_EDITS_PER_FILE) {
      edits.splice(0, edits.length - MAX_EDITS_PER_FILE);
      file.overflow = true;
    }
    if (occurredMs < Date.parse(file.firstAt)) file.firstAt = occurredAt;
    file.lastAt = edits[edits.length - 1].at;
    file.change = mergeChange(file.change, change);
    session.files[filePath] = file;
    session.updatedAt = Date.now();

    pruneFiles(session);
    pruneSessions();
    schedulePersist();
    notify();
  }

  function handleRuntimeEvent(event) {
    if (!loaded) {
      pendingEvents.push(event);
      if (pendingEvents.length > MAX_PENDING_EVENTS) pendingEvents.shift();
      return;
    }
    applyFileEvent(event);
  }

  function handleTurnStarted(event) {
    if (!event || typeof event !== "object" || typeof event.runId !== "string" || !event.runId) return;
    runSessions.set(event.runId, {
      engine: typeof event.engine === "string" ? event.engine : "",
      sessionId: typeof event.sessionId === "string" && event.sessionId ? event.sessionId : null,
      workspacePath:
        event.workspace && typeof event.workspace.path === "string"
          ? trimTrailingSlash(event.workspace.path)
          : "",
    });
    if (runSessions.size > 300) runSessions.delete(runSessions.keys().next().value);
  }

  function handleActivated(payload) {
    if (!payload || typeof payload !== "object") return;
    active = {
      engine: typeof payload.engine === "string" ? payload.engine : null,
      sessionId: typeof payload.sessionId === "string" ? payload.sessionId : null,
    };
    notify();
  }

  function sessionsForWorkspace(workspacePath) {
    if (!workspacePath) return [];
    const rows = [];
    for (const [key, session] of Object.entries(data.sessions)) {
      if (!samePath(session.workspacePath, workspacePath)) continue;
      rows.push({ ...session, key });
    }
    rows.sort((left, right) => right.updatedAt - left.updatedAt);
    return rows;
  }

  function sortedFiles(session) {
    return Object.values(session.files).sort(
      (left, right) => Date.parse(right.lastAt) - Date.parse(left.lastAt),
    );
  }

  function editCount(session) {
    let total = 0;
    for (const file of Object.values(session.files)) total += file.edits.length;
    return total;
  }

  const TAB_LABEL = "会话改动";

  function DiffIcon({ className }) {
    // 宿主默认把插件页签渲染成 icon-only；这里把图标和文字放进同一个
    // icon 插槽（宽高由 .sfr-tab-glyph 覆盖），让页签上直接显示「会话改动」。
    return h(
      "span",
      { className: `${className || ""} sfr-tab-glyph` },
      h(
        "svg",
        {
          viewBox: "0 0 16 16",
          width: 16,
          height: 16,
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.5,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": true,
          style: { flexShrink: 0 },
        },
        h("path", { d: "M4 1.5h5l3 3v10H4z" }),
        h("path", { d: "M9 1.5v3h3" }),
        h("path", { d: "M5.5 8.5h5M5.5 11h3" }),
      ),
      h("span", null, TAB_LABEL),
    );
  }

  function SessionFileReview({ workspacePath }) {
    const [, setTick] = useState(0);
    const [pinned, setPinned] = useState(null);
    const [openPath, setOpenPath] = useState(null);

    useEffect(() => {
      let alive = true;
      const listener = () => {
        if (alive) setTick((value) => value + 1);
      };
      listeners.add(listener);
      return () => {
        alive = false;
        listeners.delete(listener);
      };
    }, []);

    useEffect(() => {
      if (!openPath) return undefined;
      const onKeyDown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setOpenPath(null);
        }
      };
      document.addEventListener("keydown", onKeyDown, true);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }, [openPath]);

    useEffect(() => {
      if (harvestSessionTitles()) notify();
    });

    const activeKey =
      active.engine && active.sessionId && workspacePath
        ? sessionKey(workspacePath, active.engine, active.sessionId)
        : null;
    const workspaceSessions = sessionsForWorkspace(workspacePath);
    const pinnedValid =
      pinned && data.sessions[pinned] && samePath(data.sessions[pinned].workspacePath, workspacePath)
        ? pinned
        : null;
    const selectedKey = pinnedValid || activeKey;
    const session = selectedKey ? data.sessions[selectedKey] : null;
    const files = session ? sortedFiles(session) : [];
    const openFile = openPath && session ? session.files[openPath] : null;
    const summary = [
      `${files.length} 个文件`,
      session ? `${editCount(session)} 次改动` : "",
      session ? `更新 ${formatClock(new Date(session.updatedAt).toISOString())}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    const emptyText = (() => {
      if (!workspacePath) return "当前没有工作区。";
      if (session) {
        return "本次会话还没有记录到文件改动。插件只记录启用之后发生的编辑工具改动；通过终端命令间接修改的文件不在记录里。";
      }
      if (!active.engine || !active.sessionId) return "没有打开的会话。打开聊天会话后，这里会显示它修改过的文件。";
      return "当前会话还没有文件改动记录。插件只记录启用之后发生的编辑工具改动；通过终端命令间接修改的文件不在记录里。";
    })();

    const modal = openFile
      ? h(
          "div",
          { className: "sfr-modal-backdrop", onClick: () => setOpenPath(null) },
          h(
            "div",
            {
              className: "sfr-modal",
              role: "dialog",
              "aria-modal": "true",
              "aria-label": openFile.path,
              onClick: (event) => event.stopPropagation(),
            },
            h(
              "div",
              { className: "sfr-modal-head" },
              h("span", { className: "sfr-modal-title" }, openFile.path),
              h("span", { className: "sfr-badge" }, changeLabel(openFile.change)),
              h("span", { className: "sfr-hint" }, `共 ${openFile.edits.length} 次改动`),
              h(
                "button",
                {
                  type: "button",
                  className: "sfr-btn",
                  onClick: () => setOpenPath(null),
                },
                "关闭",
              ),
            ),
            h(
              "div",
              { className: "sfr-modal-body" },
              openFile.overflow
                ? h(
                    "div",
                    { className: "sfr-hint sfr-modal-note" },
                    `更早的改动已超出单文件保留上限，这里只列出最近 ${MAX_EDITS_PER_FILE} 次。`,
                  )
                : null,
              openFile.edits
                .map((edit, index) => ({ edit, index }))
                .reverse()
                .map(({ edit, index }) =>
                  h(
                    "details",
                    {
                      key: `${edit.at}#${index}`,
                      className: "sfr-edit",
                      open: index === openFile.edits.length - 1,
                    },
                    h(
                      "summary",
                      { className: "sfr-edit-head" },
                      h("span", null, `第 ${index + 1} 次改动 · ${formatClock(edit.at, true)}`),
                      h("span", { className: "sfr-badge" }, changeLabel(edit.change)),
                    ),
                    edit.preview
                      ? h(
                          "pre",
                          { className: "sfr-preview" },
                          edit.preview
                            .split("\n")
                            .slice(0, 800)
                            .map((line, lineIndex) =>
                              h("div", { key: lineIndex, className: previewLineClass(line) }, line.length ? line : " "),
                            ),
                        )
                      : h(
                          "div",
                          { className: "sfr-empty" },
                          "这次改动没有可展示的内容（引擎未提供编辑参数，或预览已按容量清理）。",
                        ),
                  ),
                ),
            ),
          ),
        )
      : null;

    return h(
      "div",
      { className: "sfr-root" },
      h(
        "div",
        { className: "sfr-header" },
        h(
          "div",
          { className: "sfr-title-row" },
          h("span", { className: "sfr-title" }, TAB_LABEL),
          h("span", { className: "sfr-hint" }, summary),
        ),
        workspaceSessions.length
          ? h(
              "select",
              {
                className: "sfr-select",
                value: pinnedValid || "",
                onChange: (event) => setPinned(event.target.value || null),
                title: "切换要查看的会话记录",
              },
              h("option", { value: "" }, "跟随当前会话"),
              workspaceSessions.map((row) =>
                h(
                  "option",
                  { key: row.key, value: row.key },
                  `${row.key === activeKey ? "当前 · " : ""}${sessionName(row)} · ${row.engine} · ${Object.keys(row.files).length} 个文件 · ${editCount(row)} 次改动 · ${formatClock(new Date(row.updatedAt).toISOString())}`,
                ),
              ),
            )
          : null,
        session
          ? h(
              "div",
              { className: "sfr-meta", title: session.workspacePath },
              `${sessionName(session)} · ${session.engine} · 更新 ${formatClock(new Date(session.updatedAt).toISOString())}`,
            )
          : null,
        h(
          "div",
          { className: "sfr-hint" },
          "点击文件行弹窗查看改动内容；本插件只记录改动，不会修改或回滚文件。",
        ),
      ),
      files.length
        ? h(
            "div",
            { className: "sfr-list" },
            files.map((file) =>
              h(
                "div",
                {
                  key: file.path,
                  className: "sfr-row",
                  role: "button",
                  tabIndex: 0,
                  onClick: () => setOpenPath(file.path),
                  onKeyDown: (event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setOpenPath(file.path);
                    }
                  },
                  title: "点击弹窗查看改动内容",
                },
                h(
                  "div",
                  { className: "sfr-row-main" },
                  h("span", { className: "sfr-path" }, file.path),
                  h("span", { className: "sfr-btn sfr-btn-ghost" }, "查看"),
                ),
                h(
                  "div",
                  { className: "sfr-row-sub" },
                  h("span", { className: "sfr-badge" }, changeLabel(file.change)),
                  h("span", { className: "sfr-hint" }, `改动 ${file.edits.length} 次`),
                  h("span", { className: "sfr-hint" }, `首次 ${formatClock(file.firstAt)}`),
                  h("span", { className: "sfr-hint" }, `最近 ${formatClock(file.lastAt)}`),
                ),
              ),
            ),
          )
        : h("div", { className: "sfr-empty" }, emptyText),
      modal,
    );
  }

  ctx.hooks.registerTurnHooks({ onTurnStarted: handleTurnStarted, onRuntimeEvent: handleRuntimeEvent });
  ctx.events.on("session://activated", handleActivated);
  ctx.ui.registerPanelTab({
    key: "review",
    label: () => TAB_LABEL,
    icon: DiffIcon,
    component: SessionFileReview,
    order: 20,
  });

  void (async () => {
    try {
      const saved = await ctx.storage.get(STORAGE_KEY);
      if (!disposed) data = sanitizeRecords(saved);
    } catch (error) {
      console.error("[session-file-review] failed to load records", error);
    } finally {
      if (!disposed) {
        loaded = true;
        for (const event of pendingEvents.splice(0)) applyFileEvent(event);
        pruneSessions();
        notify();
      }
    }
  })();

  return () => {
    disposed = true;
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    listeners.clear();
    runSessions.clear();
    seenEventIds.clear();
    void save();
  };
}
