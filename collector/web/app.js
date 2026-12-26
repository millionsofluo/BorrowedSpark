const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const state = {
  page: "archive", provider: "kimi", providers: [], keyStatus: {}, keyInputs: {},
  entries: [], models: [], queue: [], runs: [], questionSets: [], running: false, stopRequested: false,
};
const PAGE_LABELS = { archive: "ARCHIVE / 档案总览", discover: "DISCOVER / 发现模型", capture: "CAPTURE / 采集队列", settings: "CONNECTIONS / API 配置", questions: "QUESTION SETS / 问题集", map: "COLLECTION MAP / 采集地图", helper: "LOCAL DIAGNOSTICS / 日志" };

function setGlobalStatus(message, kind = "") { const node = $("#globalStatus"); node.textContent = message; node.className = `top-status ${kind}`; }
function setInline(node, message, kind = "") { if (!node) return; node.textContent = message; node.className = `inline-message ${kind}`; node.hidden = false; }
function providerName(id) { return state.providers.find((item) => item.id === id)?.name || id; }
function providerKey(provider) { return state.keyInputs[provider] || ""; }
function isConfigured(provider) { return Boolean(state.keyStatus[provider]?.configured || providerKey(provider)); }
function escapeText(value) { return String(value ?? ""); }
function formatMismatchReason(content, error = "") {
  if (typeof content !== "string" || !content.trim()) {
    return /返回格式错误|格式不匹配/i.test(String(error)) ? "模型返回格式不匹配" : "";
  }
  const value = content.trimStart();
  if (!value.startsWith("# Spark Entry Template")) return "缺少约定的模板标题";
  const missing = Array.from({length: 7}, (_, index) => `Q${String(index + 1).padStart(3, "0")}`).filter((id) => !new RegExp(`^###\\s+${id}\\b`, "m").test(value));
  if (missing.length) return `缺少问题段落：${missing.join(", ")}`;
  if (!value.includes("## Archival Note")) return "缺少 ## Archival Note";
  if (/{{[A-Z0-9_]+}}|\[Insert (?:full response|在此填写)|<RESOLVE_/i.test(value)) return "仍含未填写的模板占位符";
  return "";
}
function activeQuestionSet(id) { return state.questionSets.find((item) => item.id === id) || state.questionSets[0] || { id: "v1", label: "Version 1", questions: [] }; }
function questionSetLabel(id) { return activeQuestionSet(id).label || id || "Version 1"; }

async function getJSON(path) { const response = await fetch(path, { cache: "no-store" }); const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`); return data; }
async function post(path, body) { const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const data = await response.json().catch(() => ({})); if (!response.ok) { const error = new Error(data.error || `HTTP ${response.status}`); error.details = data; error.status = response.status; throw error; } return data; }

function errorDetail(error) {
  const details = error?.details || {};
  const parts = [error?.message || "未知错误"];
  if (details.runId) parts.push(`运行记录 #${details.runId}`);
  if (details.maxTokens) parts.push(`输出上限 ${details.maxTokens} tokens`);
  return parts.join(" · ");
}

function goPage(page) {
  if (!PAGE_LABELS[page]) return;
  state.page = page;
  $$(".page").forEach((node) => { node.hidden = node.dataset.pageView !== page; node.classList.toggle("active", node.dataset.pageView === page); });
  $$(".nav-item").forEach((node) => node.classList.toggle("active", node.dataset.page === page));
  $("#contextLabel").textContent = PAGE_LABELS[page];
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (page === "archive") loadEntries().catch((error) => setGlobalStatus(`档案读取失败：${error.message}`, "error"));
  if (page === "capture") loadRuns().catch((error) => setGlobalStatus(`运行记录读取失败：${error.message}`, "error"));
  if (page === "settings") { loadKeyStatus().catch((error) => setGlobalStatus(`密钥状态读取失败：${error.message}`, "error")); renderProviderCards(); }
  if (page === "helper") loadLogs().catch((error) => setGlobalStatus(`日志读取失败：${error.message}`, "error"));
  if (page === "map") loadCollectionMap();
}

function renderProviderOptions() {
  const selects = [$("#discoverProvider")];
  selects.forEach((select) => {
    if (!select) return;
    const previous = select.value || state.provider;
    select.replaceChildren();
    state.providers.forEach((provider) => { const option = document.createElement("option"); option.value = provider.id; option.textContent = provider.name; select.append(option); });
    select.value = state.providers.some((item) => item.id === previous) ? previous : state.providers[0]?.id || "";
  });
  const filter = $("#archiveProviderFilter");
  if (filter) { const previous = filter.value; filter.replaceChildren(); const all = document.createElement("option"); all.value = ""; all.textContent = "全部提供方"; filter.append(all); [...new Set(state.entries.map((entry) => entry.provider).filter(Boolean))].sort().forEach((id) => { const option = document.createElement("option"); option.value = id; option.textContent = providerName(id) === id ? id : providerName(id); filter.append(option); }); filter.value = previous; }
}

async function loadProviders() {
  const data = await getJSON("/api/providers");
  state.providers = data.providers || [];
  if (!state.providers.length) state.providers = [{ id: "kimi", name: "Kimi / Moonshot AI", baseUrl: "" }];
  if (!state.providers.some((item) => item.id === state.provider)) state.provider = state.providers[0].id;
  renderProviderOptions(); renderProviderCards();
}

async function loadKeyStatus() {
  const data = await getJSON("/api/keys"); state.keyStatus = data.providers || {};
  $("#settingsFileHint").textContent = `${data.file} · 已忽略 Git`;
  renderProviderCards();
}

async function loadQuestionSets() {
  const data = await getJSON("/api/questions");
  state.questionSets = data.versions || [];
  renderQuestionSetOptions();
  renderQuestionSetPage();
}

function renderQuestionSetOptions() {
  const selects = [$("#questionSetSelect"), $("#captureQuestionSet")];
  selects.forEach((select) => {
    if (!select) return;
    const previous = select.value || state.questionSets[0]?.id || "v1";
    select.replaceChildren();
    state.questionSets.forEach((version) => { const option = document.createElement("option"); option.value = version.id; option.textContent = `${version.label} · ${version.questions.length} 题`; select.append(option); });
    select.value = state.questionSets.some((version) => version.id === previous) ? previous : state.questionSets[0]?.id || "v1";
  });
}

function renderQuestionSetPage() {
  const select = $("#questionSetSelect"); const version = activeQuestionSet(select?.value); if (!version) return;
  $("#questionSetTitle").textContent = version.label;
  $("#questionSetMeta").textContent = `${version.source || "questions/QUESTION_SET.md"} · ${version.questions.length} 道问题 · 采集时会将此版本写入元数据`;
  const root = $("#questionList"); root.replaceChildren();
  version.questions.forEach((question) => { const item = document.createElement("article"); item.className = "question-item"; const number = document.createElement("div"); number.className = "question-number"; number.textContent = question.id; const en = document.createElement("p"); en.className = "question-en"; en.textContent = question.english; const zh = document.createElement("p"); zh.className = "question-zh"; zh.textContent = question.chinese; item.append(number, en, zh); root.append(item); });
}

function renderProviderCards() {
  const root = $("#providerCards"); if (!root || !state.providers.length) return; root.replaceChildren();
  state.providers.forEach((provider) => {
    const card = document.createElement("article"); card.className = "provider-card";
    const info = document.createElement("div"); const name = document.createElement("strong"); name.className = "provider-card-name"; name.textContent = provider.name; const id = document.createElement("span"); id.className = "provider-card-id"; id.textContent = provider.id; const url = document.createElement("span"); url.className = "provider-card-url"; url.textContent = provider.baseUrl || "兼容 API"; info.append(name, id, url); const consoleLink = document.createElement("a"); consoleLink.className = "provider-console-link"; consoleLink.textContent = "打开 API 控制台 ↗"; consoleLink.href = provider.consoleUrl || ""; consoleLink.target = "_blank"; consoleLink.rel = "noopener noreferrer"; if (!provider.consoleUrl) { consoleLink.textContent = "未设置控制台链接"; consoleLink.removeAttribute("target"); } info.append(consoleLink);
    const stateNode = document.createElement("span"); const usable = provider.checkedAt && provider.modelCount >= 0; stateNode.className = `provider-state ${isConfigured(provider.id) ? "configured" : ""}`; stateNode.textContent = isConfigured(provider.id) ? (provider.keyHint || state.keyStatus[provider.id]?.hint || "已配置") : "未配置";
    const actions = document.createElement("div"); actions.className = "provider-card-actions";
    const input = document.createElement("input"); input.type = "password"; input.autocomplete = "off"; input.placeholder = isConfigured(provider.id) ? "输入新 key 可替换当前配置" : "输入 API key"; input.dataset.provider = provider.id; input.addEventListener("input", (event) => { state.keyInputs[provider.id] = event.target.value.trim(); });
    const save = document.createElement("button"); save.className = "small-button"; save.type = "button"; save.textContent = "保存"; save.onclick = () => saveProviderKey(provider.id, input, save);
    const test = document.createElement("button"); test.className = "small-button"; test.type = "button"; test.textContent = "检测连接"; test.onclick = () => testProvider(provider.id, test);
    actions.append(input, save, test);
    const quota = document.createElement("div"); quota.className = "quota-line"; const api = document.createElement("span"); api.innerHTML = `API：<strong>${usable ? "可用" : "未检测"}</strong>`; const models = document.createElement("span"); models.innerHTML = `模型：<strong>${provider.modelCount || 0} 个</strong>`; const balance = document.createElement("span"); balance.innerHTML = `额度：<strong>${provider.quota?.label || "未检测"}</strong>`; quota.append(api, models, balance);
    const modelDetails = document.createElement("details"); modelDetails.className = "provider-models"; const summary = document.createElement("summary"); summary.textContent = `支持模型列表（${provider.models?.length || 0}）`; const modelList = document.createElement("div"); modelList.className = "supported-models"; (provider.models || []).slice(0, 80).forEach((model) => { const chip = document.createElement("span"); chip.textContent = model.id || model; modelList.append(chip); }); if (!provider.models?.length) { const empty = document.createElement("span"); empty.textContent = "检测后加载"; modelList.append(empty); } modelDetails.append(summary, modelList);
    const parameter = document.createElement("div"); parameter.className = "provider-parameter-note"; parameter.textContent = `生成参数：${provider.parameterNote || "使用上游默认参数"}；${provider.tokenParameter || "max_tokens"}=16000`; card.append(info, stateNode, actions, quota, modelDetails, parameter); root.append(card);
  });
}

async function saveProviderKey(provider, input, button) {
  const key = input.value.trim(); if (!key) { setGlobalStatus("请输入 API key 后再保存。", "error"); return; }
  button.disabled = true; button.textContent = "保存中…";
  try { const data = await post("/api/keys", { keys: { [provider]: key } }); state.keyStatus = data.providers || {}; state.keyInputs[provider] = ""; input.value = ""; renderProviderCards(); setGlobalStatus(`${providerName(provider)} 已保存到本机。`); }
  catch (error) { setGlobalStatus(`保存失败：${error.message}`, "error"); }
  finally { button.disabled = false; button.textContent = "保存"; }
}

async function testProvider(provider, button) {
  if (!isConfigured(provider)) { setGlobalStatus("先在 API 配置中保存该提供方的 key。", "error"); goPage("settings"); return; }
  button.disabled = true; button.textContent = "检测中…";
  try { const data = await post("/api/check", { provider, key: providerKey(provider) }); state.providers = state.providers.map((item) => item.id === provider ? { ...item, checkedAt: data.checkedAt, modelCount: data.modelCount, models: data.models, quota: data.quota } : item); renderProviderCards(); setGlobalStatus(`${providerName(provider)} 可达，读取到 ${data.modelCount} 个模型`); }
  catch (error) { setGlobalStatus(`连接失败：${error.message}`, "error"); }
  finally { button.disabled = false; button.textContent = "检测连接"; }
}

function updateArchiveStats() {
  const entries = state.entries; const models = new Set(entries.map((entry) => entry.model).filter(Boolean)); const providers = new Set(entries.map((entry) => entry.provider).filter(Boolean));
  $("#entryCount").textContent = entries.length; $("#archiveModelCount").textContent = models.size; $("#archiveProviderCount").textContent = providers.size;
  const latest = entries[0]; $("#lastEntryDate").textContent = latest?.date || latest?.recordedAt?.slice(0, 10) || "—"; $("#lastEntryModel").textContent = latest?.model || "等待第一道火花";
}

function renderArchive() {
  updateArchiveStats(); renderProviderOptions();
  const root = $("#archiveList"); const term = $("#archiveSearch").value.trim().toLowerCase(); const provider = $("#archiveProviderFilter").value;
  const entries = state.entries.filter((entry) => { const haystack = `${entry.model} ${entry.provider} ${entry.path}`.toLowerCase(); return (!term || haystack.includes(term)) && (!provider || entry.provider === provider); });
  $("#archiveResultCount").textContent = `${entries.length} 条`;
  root.replaceChildren(); if (!entries.length) { root.innerHTML = '<div class="empty-state">没有符合条件的档案。</div>'; return; }
  entries.forEach((entry) => {
    const item = document.createElement("article"); item.className = "archive-item"; const main = document.createElement("div"); main.className = "archive-main"; const model = document.createElement("div"); model.className = "archive-model"; model.textContent = entry.model || entry.path; const meta = document.createElement("div"); meta.className = "archive-meta";
    [entry.provider || "未知提供方", entry.date || entry.recordedAt || "时间未知", `${entry.questionCount || 0} 题`, entry.path].forEach((value) => { const span = document.createElement("span"); span.textContent = value; meta.append(span); }); main.append(model, meta);
    const actions = document.createElement("div"); actions.className = "archive-actions"; const status = document.createElement("span"); status.className = "archive-status"; status.textContent = "已保存"; const view = document.createElement("button"); view.className = "view-button"; view.type = "button"; view.textContent = "查看原文 →"; view.onclick = () => openEntry(entry); actions.append(status, view); item.append(main, actions); root.append(item);
  });
}

async function loadEntries() { const data = await getJSON("/api/entries"); state.entries = data.entries || []; renderArchive(); }

function inlineMarkdown(value) {
  return escapeText(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>');
}

function renderMarkdown(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/); let html = ""; let paragraph = []; let list = null; let code = false; let codeLines = [];
  const flushParagraph = () => { if (paragraph.length) { html += `<p>${paragraph.map((line) => inlineMarkdown(line)).join("<br>")}</p>`; paragraph = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const line of lines) {
    if (line.trim().startsWith("```") && !code) { flushParagraph(); closeList(); code = true; codeLines = []; continue; }
    if (line.trim().startsWith("```") && code) { html += `<pre><code>${escapeText(codeLines.join("\n"))}</code></pre>`; code = false; codeLines = []; continue; }
    if (code) { codeLines.push(line); continue; }
    if (!line.trim()) { flushParagraph(); closeList(); continue; }
    const heading = line.match(/^(#{1,3})\s+(.+)$/); if (heading) { flushParagraph(); closeList(); const level = heading[1].length; html += `<h${level}>${inlineMarkdown(heading[2])}</h${level}>`; continue; }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { flushParagraph(); closeList(); html += "<hr>"; continue; }
    const quote = line.match(/^\s*>\s?(.*)$/); if (quote) { flushParagraph(); closeList(); html += `<blockquote>${inlineMarkdown(quote[1])}</blockquote>`; continue; }
    const unordered = line.match(/^\s*[-*+]\s+(.+)$/); const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (unordered || ordered) { flushParagraph(); const wanted = unordered ? "ul" : "ol"; if (list !== wanted) { closeList(); html += `<${wanted}>`; list = wanted; } html += `<li>${inlineMarkdown((unordered || ordered)[1])}</li>`; continue; }
    closeList(); paragraph.push(line);
  }
  flushParagraph(); closeList(); if (code) html += `<pre><code>${escapeText(codeLines.join("\n"))}</code></pre>`; return html || "<p>文件为空。</p>";
}

async function openEntry(entry) {
  $("#modalTitle").textContent = entry.model || "回答原文"; $("#modalMeta").textContent = `${entry.provider || "未知提供方"} · ${entry.date || entry.recordedAt || "时间未知"} · ${entry.questionSet || "Version 1"} · ${entry.path}`; $("#modalContent").innerHTML = "<p>正在读取…</p>"; $("#entryModal").hidden = false;
  try { const data = await getJSON(`/api/entry?path=${encodeURIComponent(entry.path)}`); $("#modalContent").innerHTML = renderMarkdown(data.content || ""); }
  catch (error) { try { const fallback = await fetch(`/${entry.path}`, { cache: "no-store" }); if (!fallback.ok) throw new Error(`HTTP ${fallback.status}`); $("#modalContent").innerHTML = renderMarkdown(await fallback.text()); } catch (fallbackError) { $("#modalContent").innerHTML = `<p>读取失败：${inlineMarkdown(error.message)}。备用路径也失败（${inlineMarkdown(fallbackError.message)}）。</p>`; } }
}
function closeModal() { $("#entryModal").hidden = true; }

function reasoningLabel(model) { const reasoning = model.reasoning || {}; return { label: reasoning.label || "未知", level: reasoning.level || "unknown", source: reasoning.source || "未提供" }; }
function archiveDateValue(entry) {
  const raw = entry?.date || entry?.recordedAt || "";
  const value = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00` : raw);
  return Number.isFinite(value) ? value : 0;
}
function archiveEntryForModel(model) { const paths = model.archiveMatches || []; return state.entries.filter((entry) => paths.includes(entry.path)).sort((a, b) => archiveDateValue(b) - archiveDateValue(a))[0] || null; }
function archiveAgeDays(entry) { const value = archiveDateValue(entry); return value ? Math.max(0, Math.floor((Date.now() - value) / 86400000)) : null; }
function isRecentEntry(entry) { const days = archiveAgeDays(entry); return days !== null && days <= 7; }
function archiveAgeLabel(entry) {
  const days = archiveAgeDays(entry);
  if (days === null) return "有历史结果";
  if (days === 0) return "今天测过";
  if (days <= 7) return `${days} 天前测过`;
  if (days < 60) return `${Math.floor(days / 7)} 周前测过`;
  if (days < 730) return `${Math.floor(days / 30.44)} 个月前测过`;
  return `${Math.floor(days / 365.25)} 年前测过`;
}
function renderModels() {
  const body = $("#modelRows"); body.replaceChildren(); $("#discoveryModelCount").textContent = state.models.length; $("#discoveryArchivedCount").textContent = state.models.filter((model) => model.archived).length; $("#discoveryMissingCount").textContent = state.models.filter((model) => !model.archived).length;
  if (!state.models.length) { body.innerHTML = '<tr><td colspan="6" class="empty-state">尚未发现模型。</td></tr>'; return; }
  state.models.forEach((model) => {
    const queuedForModel = state.queue.filter((item) => item.provider === state.provider && item.model === model.id);
    const row = document.createElement("tr"); const checkCell = document.createElement("td"); const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.className = "model-check"; checkbox.checked = queuedForModel.length > 0; checkbox.onchange = () => { if (checkbox.checked) toggleQueue(model, true); else { state.queue = state.queue.filter((item) => !(item.provider === state.provider && item.model === model.id)); renderQueue(); } renderModels(); }; checkCell.append(checkbox);
    const modelCell = document.createElement("td"); const id = document.createElement("div"); id.className = "model-id"; id.textContent = model.id; const owned = document.createElement("div"); owned.className = "model-owned"; owned.textContent = model.ownedBy || "上游未提供归属"; modelCell.append(id, owned);
    const profile = reasoningLabel(model); const reasoningCell = document.createElement("td"); const reasoning = document.createElement("span"); reasoning.className = `reasoning-tag ${profile.level}`; reasoning.textContent = profile.label; const source = document.createElement("small"); source.textContent = ` · ${profile.source}`; reasoning.append(source); reasoningCell.append(reasoning);
    const archiveCell = document.createElement("td"); const archive = document.createElement("span"); const existing = archiveEntryForModel(model); archive.className = `archive-tag ${model.archived ? "yes" : "no"}`; archive.textContent = model.archived ? `已收集${model.archiveMatches?.length > 1 ? ` · ${model.archiveMatches.length} 次` : ""}` : "未收集"; archiveCell.append(archive); if (existing) { const age = document.createElement("small"); age.className = isRecentEntry(existing) ? "archive-recent" : "archive-old"; age.textContent = ` · ${archiveAgeLabel(existing)}`; archiveCell.append(age); }
    const ownedCell = document.createElement("td"); ownedCell.textContent = model.created ? `created ${model.created}` : "—";
    const actionCell = document.createElement("td"); const capture = document.createElement("button"); capture.className = "row-capture"; capture.type = "button"; capture.textContent = queuedForModel.length ? `再次加入队列（${queuedForModel.length}）` : "加入队列"; capture.onclick = () => { toggleQueue(model, true); renderModels(); }; actionCell.append(capture); if (existing) { const view = document.createElement("button"); view.className = "row-view-archive"; view.type = "button"; view.textContent = "看已有结果"; view.onclick = () => openEntry(existing); actionCell.append(view); }
    row.append(checkCell, modelCell, reasoningCell, archiveCell, ownedCell, actionCell); body.append(row);
  });
}

function toggleQueue(model, shouldAdd) {
  if (shouldAdd) state.queue.push({ queueId: `${Date.now()}-${Math.random().toString(36).slice(2)}`, provider: state.provider, model: model.id, reasoning: reasoningLabel(model).label, status: "queued", selected: false, result: null, error: "" });
  renderQueue();
}
function runTimestamp(run) {
  const value = Date.parse(run?.capturedAt || "");
  return Number.isFinite(value) ? value : 0;
}
function sortRunsNewestFirst(runs) {
  return [...runs].sort((a, b) => runTimestamp(b) - runTimestamp(a) || Number(b.id || 0) - Number(a.id || 0));
}
function relativeRunTime(run) {
  if (!run?.capturedAt) return "无历史记录";
  const hours = Math.max(0, Math.floor((Date.now() - new Date(run.capturedAt).getTime()) / 3600000));
  if (hours < 1) return "刚刚";
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}
function setQueueProgress(done, total, active = "") {
  const progress = $("#queueProgress"); progress.max = Math.max(1, total); progress.value = done;
  $("#progressCount").textContent = `${done} / ${total}`;
  $("#progressLabel").textContent = active ? `正在采集：${active}` : (total ? (done === total ? "本轮已结束" : "队列等待开始") : "等待开始");
}
function renderQueue() {
  const root = $("#queueRows"); $("#queueCount").textContent = state.queue.length;
  const eligible = state.queue.filter((item) => item.result?.content && !item.result.archivePath);
  const queuedRunIds = new Set(state.queue.map((item) => item.result?.runId || item.result?.id).filter(Boolean));
  const eligibleRuns = state.runs.filter((run) => run.status === "completed" && run.content && !run.archivePath && !queuedRunIds.has(run.id));
  const selected = eligible.filter((item) => item.selected).length + eligibleRuns.filter((run) => run.selected).length;
  const totalEligible = eligible.length + eligibleRuns.length;
  $("#selectedResultCount").textContent = `已选 ${selected} 条可保存结果（本机记录中 ${eligibleRuns.length} 条）`;
  $("#saveSelectedBtn").disabled = !totalEligible || state.savingSelected;
  $("#saveSelectedBtn").textContent = selected
    ? `一键保存选中结果（${selected}）`
    : `一键保存全部未归档结果（${totalEligible}）`;
  $("#selectAllResults").checked = totalEligible > 0 && selected === totalEligible;
  $("#selectAllResults").disabled = !totalEligible;
  root.replaceChildren();
  if (!state.queue.length) { root.innerHTML = '<tr><td colspan="5" class="empty-state">从“发现模型”加入待采集项。</td></tr>'; return; }
  for (const item of state.queue) {
    const row = document.createElement("tr");
    const select = document.createElement("td"); const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.className = "capture-result-check"; checkbox.checked = Boolean(item.selected); checkbox.disabled = !item.result?.content || Boolean(item.result.archivePath); checkbox.setAttribute("aria-label", `选择 ${item.model} 结果保存`); checkbox.onchange = () => { item.selected = checkbox.checked; renderQueue(); }; select.append(checkbox);
    const modelCell = document.createElement("td"); const model = document.createElement("strong"); model.className = "capture-model-name"; model.textContent = item.model; const provider = document.createElement("span"); provider.className = "capture-provider-name"; provider.textContent = `${providerName(item.provider)} · ${item.reasoning}`; modelCell.append(model, provider);
    const statusCell = document.createElement("td"); const badge = document.createElement("span"); badge.className = `capture-status status-${item.status}`; badge.textContent = ({queued:"待采集",running:"运行中",completed:"采集完成",failed:"失败",stopped:"已暂停"})[item.status] || "待采集"; statusCell.append(badge); const queueFormatIssue = formatMismatchReason(item.result?.content, item.result?.error || item.error); if (queueFormatIssue) { const formatTag=document.createElement("small"); formatTag.className="format-mismatch-tag"; formatTag.textContent=`格式不匹配：${queueFormatIssue}`; statusCell.append(formatTag); } if (item.error) { const err=document.createElement("small"); err.className="capture-error"; err.textContent=item.error; statusCell.append(err); }
    const lastCell = document.createElement("td"); const previous = item.result; if (previous?.capturedAt) { lastCell.textContent = `${relativeRunTime(previous)} · ${previous.status === "failed" ? "本次失败" : previous.archivePath ? "本次已保存为 spark" : "本次已有运行结果"}`; if (Date.now() - new Date(previous.capturedAt).getTime() <= 3 * 86400000) lastCell.classList.add("recent-run-warning"); }
    else lastCell.textContent = "尚未采集";
    const actions = document.createElement("td"); actions.className="capture-row-actions";
    if (item.result) { const view=document.createElement("button"); view.type="button"; view.className="view-run"; view.textContent="查看结果"; view.onclick=()=>showRun(item.result); actions.append(view); }
    const remove=document.createElement("button"); remove.type="button"; remove.className="queue-remove"; remove.textContent="移除"; remove.disabled=state.running && item.status==="running"; remove.onclick=()=>{state.queue=state.queue.filter((x)=>x!==item);renderQueue();renderModels();}; actions.append(remove);
    row.append(select,modelCell,statusCell,lastCell,actions); root.append(row);
  }
}

async function discover(provider = $("#discoverProvider").value || state.provider) {
  state.provider = provider; $("#discoverProvider").value = provider; $("#discoverProviderTitle").textContent = providerName(provider); const message = $("#discoverMessage");
  if (!isConfigured(provider)) { setInline(message, "该提供方还没有本机 API key，请先去 API 配置保存。", "error"); throw new Error("该提供方尚未配置 API key"); }
  const button = $("#discoverBtn"); button.disabled = true; button.textContent = "读取中…"; setInline(message, `正在向 ${providerName(provider)} 请求模型清单…`);
  try { const data = await post("/api/models", { provider, key: providerKey(provider) }); state.models = data.models || []; renderModels(); setInline(message, `已读取 ${state.models.length} 个模型。匹配结果来自当前仓库的 sparks/ 目录。`, "ok"); setGlobalStatus(`${providerName(provider)} 清单已更新`); return data; }
  catch (error) { setInline(message, `读取失败：${error.message}`, "error"); setGlobalStatus("模型清单读取失败", "error"); throw error; }
  finally { button.disabled = false; button.textContent = "读取模型清单 →"; }
}

function renderRuns() {
  const root = $("#runs"); root.replaceChildren();
  const completed = state.runs.filter((run) => run.status === "completed");
  const savedCount = completed.filter((run) => run.archivePath).length;
  const pendingCount = completed.length - savedCount;
  const failedCount = state.runs.filter((run) => run.status === "failed").length;
  const summary = $("#runSummary");
  if (summary) summary.textContent = `全部 ${state.runs.length} 条 · 已保存 ${savedCount} · 待保存 ${pendingCount} · 失败 ${failedCount} · 最新在前`;
  if (!state.runs.length) { root.innerHTML = '<div class="empty-state">还没有运行记录。</div>'; return; }
  sortRunsNewestFirst(state.runs).slice(0, 100).forEach((run) => {
    const item = document.createElement("div"); item.className = `run-item ${run.status === "failed" ? "run-item-failed" : ""}`;
    const select = document.createElement("input"); select.type = "checkbox"; select.className = "run-save-check"; select.checked = Boolean(run.selected); select.disabled = run.status !== "completed" || !run.content || Boolean(run.archivePath) || state.queue.some((q) => (q.result?.runId || q.result?.id) === run.id); select.setAttribute("aria-label", `选择 ${run.model} 运行结果保存`); select.onchange = () => { run.selected = select.checked; renderQueue(); };
    const model = document.createElement("div"); model.className = "run-model"; model.textContent = run.model;
    const status = document.createElement("span");
    const statusKey = run.status === "failed" ? "failed" : (run.archivePath ? "saved" : "pending");
    status.className = `run-status run-status-${statusKey}`;
    const formatIssue = formatMismatchReason(run.content, run.error);
    status.textContent = formatIssue ? `格式不匹配 · ${statusKey === "saved" ? "已保存到 Spark" : "结果待保存"}` : (statusKey === "failed" ? "调用失败" : (statusKey === "saved" ? "已保存到 Spark" : "结果待保存"));
    if (formatIssue) { status.title = formatIssue; status.classList.add("run-status-format"); }
    const meta = document.createElement("span"); meta.className = "run-meta"; meta.textContent = `运行记录 #${run.id} · ${run.capturedAt} · ${providerName(run.provider)}${run.error ? ` · ${run.error}` : ""}`;
    const archive = document.createElement("span"); archive.className = "run-archive-path"; archive.textContent = run.archivePath ? `归档位置：${run.archivePath}` : (run.saveError ? `保存失败：${run.saveError}` : "");
    const view = document.createElement("button"); view.className = "view-run"; view.type = "button"; view.textContent = run.status === "failed" ? "查看失败详情 →" : "查看回答 →"; view.onclick = () => showRun(run);
    const save = document.createElement("button"); save.className = "run-save-button"; save.type = "button"; save.textContent = run.archivePath ? "已保存" : "保存为 Spark"; save.disabled = !run.content?.trim() || Boolean(run.archivePath) || state.savingSelected; save.onclick = () => saveRun(run);
    item.append(select, model, status, meta, archive, view, save); root.append(item);
  });
}

async function loadRuns() { const data = await getJSON("/api/runs"); const selected = new Set(state.runs.filter((run) => run.selected).map((run) => run.id)); state.runs = sortRunsNewestFirst((data.runs || []).map((run) => ({ ...run, selected: selected.has(run.id) }))); renderRuns(); renderQueue(); }

async function loadLogs() {
  const data = await getJSON("/api/logs");
  const viewer = $("#logViewer");
  viewer.textContent = (data.lines || []).join("\n") || "暂无日志记录。";
  $("#logFileHint").textContent = `${data.file || "collector/logs/collector.log"} · 每日轮转，保留 14 天`;
  $("#logUpdatedAt").textContent = `已加载 ${data.lines?.length || 0} 行 · ${new Date().toLocaleTimeString()}`;
}

function showRun(run) {
  if (!run) return;
  $("#modalTitle").textContent = `${run.model || "模型结果"} · ${run.status === "failed" ? "采集失败" : "回答结果"}`;
  $("#modalMeta").textContent = `${providerName(run.provider)} · ${run.capturedAt || "时间未知"} · ${run.questionSet || "v1"}${run.archivePath ? ` · 已归档 ${run.archivePath}` : ""}`;
  const hasContent = typeof run.content === "string" && Boolean(run.content.trim());
  const formatIssue = formatMismatchReason(run.content, run.error);
  const parts = [];
  if (run.status === "failed") parts.push(`<p>${inlineMarkdown(run.error || "模型调用失败")}</p>`);
  if (formatIssue) parts.push(`<p class="inline-message error">格式不匹配：${formatIssue}。以下为模型原文；是否保存由你判断。</p>`);
  if (hasContent) parts.push(renderMarkdown(run.content));
  else if (run.status !== "failed") parts.push("没有保存完整回答内容。");
  $("#modalContent").innerHTML = parts.join("");
  $("#entryModal").hidden = false;
}

async function saveSelectedResults() {
  if (state.savingSelected) return;
  // With no explicit selection, make the primary action useful as a true
  // one-click save for every eligible local run. Explicit multi-selection is
  // still respected whenever at least one checkbox is checked.
  const hasSelection = state.queue.some((item) => item.selected && item.result?.content && !item.result.archivePath)
    || state.runs.some((run) => run.selected && run.status === "completed" && run.content && !run.archivePath);
  if (!hasSelection) {
    state.queue.filter((item) => item.result?.content && !item.result.archivePath).forEach((item) => { item.selected = true; });
    const queuedIds = new Set(state.queue.map((item) => item.result?.runId || item.result?.id).filter(Boolean));
    state.runs.filter((run) => run.status === "completed" && run.content && !run.archivePath && !queuedIds.has(run.id)).forEach((run) => { run.selected = true; });
  }
  const queued = state.queue.filter((item) => item.selected && item.result?.content && !item.result.archivePath).map((item) => ({item,run:item.result}));
  const queuedIds = new Set(queued.map(({run}) => run.runId || run.id).filter(Boolean));
  const historical = state.runs.filter((run) => run.selected && run.status === "completed" && run.content && !run.archivePath && !queuedIds.has(run.id)).map((run) => ({item:null,run}));
  const selected = [...queued,...historical];
  if (!selected.length) return;
  state.savingSelected = true; renderQueue();
  let saved = 0;
  for (const {item,run} of selected) {
    try {
      const result = await post("/api/archive", {provider:run.provider,model:run.model,content:run.content,capturedAt:run.capturedAt,questionSet:run.questionSet || "v1",runId:run.runId || run.id});
      run.archivePath = result.path; run.selected = false;
      if (item) { item.result.archivePath = result.path; item.selected = false; }
      saved += 1;
    } catch (error) { if (item) item.error = `保存失败：${errorDetail(error)}`; else run.saveError = errorDetail(error); }
    renderRuns(); renderQueue();
  }
  state.savingSelected = false; renderQueue(); await Promise.all([loadEntries(),loadRuns()]);
  setGlobalStatus(`已保存 ${saved}/${selected.length} 条 spark`, saved === selected.length ? "" : "error");
}

async function saveRun(run) {
  if (!run?.content?.trim() || run.archivePath || state.savingSelected) return;
  state.savingSelected = true; renderRuns(); renderQueue();
  try {
    const result = await post("/api/archive", {provider:run.provider,model:run.model,content:run.content,capturedAt:run.capturedAt,questionSet:run.questionSet || "v1",runId:run.id});
    run.archivePath = result.path; run.saveError = "";
    await Promise.all([loadEntries(), loadRuns()]);
    setGlobalStatus(`已保存为 Spark：${result.path}`);
  } catch (error) {
    run.saveError = errorDetail(error);
    setGlobalStatus(`保存失败：${run.saveError}`, "error");
  } finally {
    state.savingSelected = false; renderRuns(); renderQueue();
  }
}


async function generateOne(item) {
  const questionSet = $("#captureQuestionSet").value || "v1";
  const result = await post("/api/generate", {provider:item.provider,model:item.model,key:providerKey(item.provider),questionSet});
  item.result = {runId:result.runId,provider:result.provider,model:result.model,capturedAt:result.capturedAt,questionSet:result.questionSet,content:result.content,status:"completed"};
  item.error = ""; item.selected = false;
  return result;
}

async function runQueue() {
  if (state.running) return;
  const todo = state.queue.filter((item) => item.status === "queued" || item.status === "failed");
  if (!todo.length) { setGlobalStatus(state.queue.length ? "没有待运行项目；结果可勾选后批量保存。" : "队列为空，请先加入模型。", state.queue.length ? "" : "error"); return; }
  state.running = true; state.stopRequested = false; $("#runQueueBtn").disabled = true; $("#clearQueueBtn").disabled = true; $("#stopQueueBtn").disabled = false; $("#stopNotice").hidden = true;
  let done = 0; setQueueProgress(0,todo.length);
  for (const item of todo) {
    if (state.stopRequested) break;
    item.status="running"; renderQueue(); setQueueProgress(done,todo.length,item.model); setGlobalStatus(`正在采集 ${item.model}…`);
    try { await generateOne(item); item.status="completed"; }
    catch (error) { const details=error.details||{}; item.status="failed"; item.error=errorDetail(error); item.result={runId:details.runId,provider:item.provider,model:item.model,capturedAt:details.capturedAt || new Date().toISOString(),questionSet:details.questionSet || $("#captureQuestionSet").value || "v1",status:"failed",error:item.error}; setGlobalStatus(`${item.model} 失败：${item.error}`,"error"); }
    done += 1; renderQueue(); setQueueProgress(done,todo.length); await loadRuns();
  }
  const stopped=state.stopRequested; state.running=false; $("#runQueueBtn").disabled=false; $("#clearQueueBtn").disabled=false; $("#stopQueueBtn").disabled=true;
  if(stopped){$("#stopNotice").textContent="已停止后续采集；当前请求完成后才会停止，未开始项目仍保留在队列中。";$("#stopNotice").hidden=false;setGlobalStatus(`已暂停，完成 ${done}/${todo.length}`);}
  else setGlobalStatus(`采集结束 ${done}/${todo.length}`,state.queue.some((x)=>x.status==="failed")?"error":"");
  renderQueue();
}
function stopQueue() {
  if (!state.running) return;
  state.stopRequested=true; $("#stopQueueBtn").disabled=true;
  $("#stopNotice").textContent="已请求停止：正在等待当前模型请求结束，不会再启动后续模型。"; $("#stopNotice").hidden=false;
  setGlobalStatus("停止请求已收到，当前模型请求仍在等待响应…");
}

async function addProvider(event) { event.preventDefault(); const id = $("#newProviderId").value.trim().toLowerCase(); const name = $("#newProviderName").value.trim(); const baseUrl = $("#newProviderUrl").value.trim(); const consoleUrl = $("#newProviderConsoleUrl").value.trim(); const key = $("#newProviderKey").value.trim(); const status = $("#providerFormStatus"); if (!id || !name || !baseUrl) { setInline(status, "请完整填写 ID、显示名称和 API 根地址。", "error"); return; } try { await post("/api/providers", { id, name, baseUrl, consoleUrl }); if (key) await post("/api/keys", { keys: { [id]: key } }); await loadProviders(); await loadKeyStatus(); $("#providerForm").reset(); setInline(status, `${name} 已登记，可以在上方测试 / 读取。`, "ok"); setGlobalStatus("新提供方已保存"); } catch (error) { setInline(status, `保存失败：${error.message}`, "error"); } }

function bind() {
  $("#reloadCollectionMapBtn").addEventListener("click", loadCollectionMap);
  $("#refreshCollectionModelsBtn").addEventListener("click", () => refreshCollectionModels(state.providers.filter((provider) => provider.configured || providerKey(provider.id)).map((provider) => provider.id)));
  $("#collectionMapSearch").addEventListener("input", renderCollectionMap);
  $("#collectionMapFilter").addEventListener("change", renderCollectionMap);
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => goPage(button.dataset.page))); $$("[data-go]").forEach((button) => button.addEventListener("click", () => goPage(button.dataset.go))); $("#quickDiscoverBtn").addEventListener("click", () => goPage("discover"));
  $("#reloadLogsBtn").addEventListener("click", () => loadLogs().catch((error) => setGlobalStatus(`日志读取失败：${error.message}`, "error")));
  $("#discoverProvider").addEventListener("change", (event) => { state.provider = event.target.value; $("#discoverProviderTitle").textContent = providerName(state.provider); }); $("#discoverBtn").addEventListener("click", () => discover().catch(() => {}));
  $("#saveSelectedBtn").addEventListener("click", saveSelectedResults); $("#selectAllResults").addEventListener("change", (event) => { const checked=event.target.checked; state.queue.filter((item) => item.result?.content && !item.result.archivePath).forEach((item) => { item.selected=checked; }); const queuedIds=new Set(state.queue.map((item)=>item.result?.runId||item.result?.id).filter(Boolean)); state.runs.filter((run)=>run.status==="completed"&&run.content&&!run.archivePath&&!queuedIds.has(run.id)).forEach((run)=>{run.selected=checked;}); renderRuns(); renderQueue(); }); $("#stopQueueBtn").addEventListener("click", stopQueue); $("#archiveSearch").addEventListener("input", renderArchive); $("#archiveProviderFilter").addEventListener("change", renderArchive); $("#reloadArchiveBtn").addEventListener("click", () => loadEntries().catch((error) => setGlobalStatus(`档案读取失败：${error.message}`, "error"))); $("#runQueueBtn").addEventListener("click", runQueue); $("#clearQueueBtn").addEventListener("click", () => { state.queue = []; renderQueue(); renderModels(); }); $("#reloadRunsBtn").addEventListener("click", () => loadRuns().catch((error) => setGlobalStatus(`运行记录读取失败：${error.message}`, "error"))); $("#providerForm").addEventListener("submit", addProvider); $("#questionSetSelect").addEventListener("change", renderQuestionSetPage); $("#captureQuestionSet").addEventListener("change", () => setGlobalStatus(`采集将使用 ${questionSetLabel($("#captureQuestionSet").value)}`));
  $$("[data-close-modal]").forEach((node) => node.addEventListener("click", closeModal)); document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeModal(); });
  Promise.all([loadProviders(), loadKeyStatus(), loadEntries(), loadRuns(), loadQuestionSets()]).catch((error) => setGlobalStatus(`初始化失败：${error.message}`, "error")); renderQueue();
}
document.addEventListener("DOMContentLoaded", bind);
