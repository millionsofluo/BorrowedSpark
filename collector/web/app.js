const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const state = {
  page: "archive", provider: "kimi", providers: [], keyStatus: {}, keyInputs: {},
  entries: [], models: [], queue: [], runs: [], questionSets: [], running: false,
};
const PAGE_LABELS = { archive: "ARCHIVE / 档案总览", discover: "DISCOVER / 发现模型", capture: "CAPTURE / 采集队列", settings: "CONNECTIONS / API 配置", questions: "QUESTION SETS / 问题集" };

function setGlobalStatus(message, kind = "") { const node = $("#globalStatus"); node.textContent = message; node.className = `top-status ${kind}`; }
function setInline(node, message, kind = "") { if (!node) return; node.textContent = message; node.className = `inline-message ${kind}`; node.hidden = false; }
function providerName(id) { return state.providers.find((item) => item.id === id)?.name || id; }
function providerKey(provider) { return state.keyInputs[provider] || ""; }
function isConfigured(provider) { return Boolean(state.keyStatus[provider]?.configured || providerKey(provider)); }
function escapeText(value) { return String(value ?? ""); }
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
    const info = document.createElement("div"); const name = document.createElement("strong"); name.className = "provider-card-name"; name.textContent = provider.name; const id = document.createElement("span"); id.className = "provider-card-id"; id.textContent = provider.id; const url = document.createElement("span"); url.className = "provider-card-url"; url.textContent = provider.baseUrl || "兼容 API"; info.append(name, id, url);
    const stateNode = document.createElement("span"); const usable = provider.checkedAt && provider.modelCount >= 0; stateNode.className = `provider-state ${isConfigured(provider.id) ? "configured" : ""}`; stateNode.textContent = isConfigured(provider.id) ? (provider.keyHint || state.keyStatus[provider.id]?.hint || "已配置") : "未配置";
    const actions = document.createElement("div"); actions.className = "provider-card-actions";
    const input = document.createElement("input"); input.type = "password"; input.autocomplete = "off"; input.placeholder = isConfigured(provider.id) ? "输入新 key 可替换当前配置" : "输入 API key"; input.dataset.provider = provider.id; input.addEventListener("input", (event) => { state.keyInputs[provider.id] = event.target.value.trim(); });
    const save = document.createElement("button"); save.className = "small-button"; save.type = "button"; save.textContent = "保存"; save.onclick = () => saveProviderKey(provider.id, input, save);
    const test = document.createElement("button"); test.className = "small-button"; test.type = "button"; test.textContent = "检测连接"; test.onclick = () => testProvider(provider.id, test);
    actions.append(input, save, test);
    const quota = document.createElement("div"); quota.className = "quota-line"; const api = document.createElement("span"); api.innerHTML = `API：<strong>${usable ? "可用" : "未检测"}</strong>`; const models = document.createElement("span"); models.innerHTML = `模型：<strong>${provider.modelCount || 0} 个</strong>`; const balance = document.createElement("span"); balance.innerHTML = `额度：<strong>${provider.quota?.label || "未检测"}</strong>`; quota.append(api, models, balance);
    const modelDetails = document.createElement("details"); modelDetails.className = "provider-models"; const summary = document.createElement("summary"); summary.textContent = `支持模型列表（${provider.models?.length || 0}）`; const modelList = document.createElement("div"); modelList.className = "supported-models"; (provider.models || []).slice(0, 80).forEach((model) => { const chip = document.createElement("span"); chip.textContent = model.id || model; modelList.append(chip); }); if (!provider.models?.length) { const empty = document.createElement("span"); empty.textContent = "检测后加载"; modelList.append(empty); } modelDetails.append(summary, modelList);
    card.append(info, stateNode, actions, quota, modelDetails); root.append(card);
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
function renderModels() {
  const body = $("#modelRows"); body.replaceChildren(); $("#discoveryModelCount").textContent = state.models.length; $("#discoveryArchivedCount").textContent = state.models.filter((model) => model.archived).length; $("#discoveryMissingCount").textContent = state.models.filter((model) => !model.archived).length;
  if (!state.models.length) { body.innerHTML = '<tr><td colspan="6" class="empty-state">尚未发现模型。</td></tr>'; return; }
  state.models.forEach((model) => {
    const row = document.createElement("tr"); const checkCell = document.createElement("td"); const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.className = "model-check"; checkbox.checked = state.queue.some((item) => item.provider === state.provider && item.model === model.id); checkbox.onchange = () => toggleQueue(model, checkbox.checked); checkCell.append(checkbox);
    const modelCell = document.createElement("td"); const id = document.createElement("div"); id.className = "model-id"; id.textContent = model.id; const owned = document.createElement("div"); owned.className = "model-owned"; owned.textContent = model.ownedBy || "上游未提供归属"; modelCell.append(id, owned);
    const profile = reasoningLabel(model); const reasoningCell = document.createElement("td"); const reasoning = document.createElement("span"); reasoning.className = `reasoning-tag ${profile.level}`; reasoning.textContent = profile.label; const source = document.createElement("small"); source.textContent = ` · ${profile.source}`; reasoning.append(source); reasoningCell.append(reasoning);
    const archiveCell = document.createElement("td"); const archive = document.createElement("span"); archive.className = `archive-tag ${model.archived ? "yes" : "no"}`; archive.textContent = model.archived ? `已收集${model.archiveMatches?.length > 1 ? ` · ${model.archiveMatches.length} 次` : ""}` : "未收集"; archiveCell.append(archive);
    const ownedCell = document.createElement("td"); ownedCell.textContent = model.created ? `created ${model.created}` : "—";
    const actionCell = document.createElement("td"); const capture = document.createElement("button"); capture.className = "row-capture"; capture.type = "button"; capture.textContent = state.queue.some((item) => item.provider === state.provider && item.model === model.id) ? "已入队" : "加入队列"; capture.onclick = () => { const exists = state.queue.some((item) => item.provider === state.provider && item.model === model.id); toggleQueue(model, !exists); renderModels(); }; actionCell.append(capture);
    row.append(checkCell, modelCell, reasoningCell, archiveCell, ownedCell, actionCell); body.append(row);
  });
}

function toggleQueue(model, shouldAdd) { const item = { provider: state.provider, model: model.id, reasoning: reasoningLabel(model).label }; state.queue = state.queue.filter((entry) => !(entry.provider === item.provider && entry.model === item.model)); if (shouldAdd) state.queue.push(item); renderQueue(); }
function renderQueue() { const root = $("#queueList"); $("#queueCount").textContent = state.queue.length; root.replaceChildren(); if (!state.queue.length) { root.innerHTML = '<div class="empty-state">从“发现模型”勾选要采集的模型。</div>'; return; } state.queue.forEach((item) => { const row = document.createElement("div"); row.className = "queue-item"; const info = document.createElement("div"); const model = document.createElement("div"); model.className = "queue-model"; model.textContent = item.model; const provider = document.createElement("span"); provider.className = "queue-provider"; provider.textContent = `${providerName(item.provider)} · ${item.reasoning}`; info.append(model, provider); const remove = document.createElement("button"); remove.className = "queue-remove"; remove.type = "button"; remove.textContent = "×"; remove.title = "移出队列"; remove.onclick = () => { state.queue = state.queue.filter((entry) => !(entry.provider === item.provider && entry.model === item.model)); renderQueue(); renderModels(); }; row.append(info, remove); root.append(row); }); }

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
  if (!state.runs.length) { root.innerHTML = '<div class="empty-state">还没有运行记录。</div>'; return; }
  state.runs.slice(0, 20).forEach((run) => {
    const item = document.createElement("div"); item.className = "run-item";
    const model = document.createElement("div"); model.className = "run-model";
    model.textContent = `${run.model} · ${run.status === "completed" ? "已完成" : run.status === "failed" ? "失败" : run.status}`;
    const meta = document.createElement("span"); meta.className = "run-meta";
    meta.textContent = `${run.capturedAt} · ${providerName(run.provider)}${run.archivePath ? " · 已保存" : run.error ? ` · ${run.error}` : ""}`;
    const view = document.createElement("button"); view.className = "view-run"; view.type = "button";
    view.textContent = run.status === "failed" ? "查看失败详情 →" : "查看回答 →";
    view.onclick = () => { goPage("capture"); renderResultCard(run); };
    item.append(model, meta, view); root.append(item);
  });
}
async function loadRuns() { const data = await getJSON("/api/runs"); state.runs = data.runs || []; renderRuns(); }

function renderResultCard(run) {
  const card = document.createElement("article"); card.className = `result-card ${run.status === "failed" ? "result-card-error" : ""}`;
  const head = document.createElement("div"); head.className = "result-head";
  const title = document.createElement("strong"); title.textContent = `${run.model} · ${run.capturedAt || "时间未知"}`;
  const meta = document.createElement("span"); meta.className = "result-head-meta";
  meta.textContent = `${providerName(run.provider)} · ${run.questionSet || "Version 1"}`;
  const save = document.createElement("button"); save.className = "save-button"; save.type = "button";
  save.textContent = run.archivePath ? `已保存 · ${run.archivePath}` : "保存为 spark";
  head.append(title, meta, save); card.append(head);
  if (run.status === "failed") {
    const failure = document.createElement("div"); failure.className = "failure-detail";
    failure.textContent = run.error || "模型调用失败，未返回更多原因。"; card.append(failure); save.remove();
  } else if (run.content) {
    const preview = document.createElement("article"); preview.className = "bundle-preview markdown-body";
    preview.innerHTML = renderMarkdown(run.content); card.append(preview);
    if (!run.archivePath) save.onclick = async () => {
      save.disabled = true; save.textContent = "保存中…";
      try {
        const result = await post("/api/archive", { provider: run.provider, model: run.model, content: run.content, capturedAt: run.capturedAt, questionSet: run.questionSet || "v1", runId: run.runId || run.id });
        save.textContent = `已保存 · ${result.path}`; run.archivePath = result.path;
        await loadEntries(); await loadRuns(); setGlobalStatus("spark 已写入仓库");
      } catch (error) { save.disabled = false; save.textContent = `保存失败：${errorDetail(error)}`; setGlobalStatus(`写入档案失败：${errorDetail(error)}`, "error"); }
    };
  } else {
    const answers = run.answers || {};
    const selectedSet = activeQuestionSet(run.questionSet || $("#captureQuestionSet")?.value || "v1");
    selectedSet.questions.forEach((question) => {
      const block = document.createElement("section"); block.className = "answer";
      const h = document.createElement("h3"); h.textContent = `${question.id} · ${question.english} / ${question.chinese}`;
      const p = document.createElement("p"); p.className = "answer-text"; p.textContent = answers[question.id] || "[missing]";
      block.append(h, p); card.append(block);
    });
    save.remove();
  }
  $("#results").prepend(card); return card;
}
async function generateOne(item) {
  $("#runStatus").textContent = `${item.model} 运行中（完整 bundle）…`;
  const questionSet = $("#captureQuestionSet").value || "v1";
  const result = await post("/api/generate", { provider: item.provider, model: item.model, key: providerKey(item.provider), questionSet });
  renderResultCard({ runId: result.runId, provider: result.provider, model: result.model, capturedAt: result.capturedAt, questionSet: result.questionSet, content: result.content, status: "completed" });
  await loadRuns(); return result;
}

async function runQueue() {
  if (state.running || !state.queue.length) { if (!state.queue.length) setGlobalStatus("队列为空，请先加入模型。", "error"); return; }
  state.running = true; $("#runQueueBtn").disabled = true; $("#results .empty-state")?.remove();
  let done = 0; const queue = [...state.queue];
  for (const item of queue) {
    try { await generateOne(item); done += 1; }
    catch (error) {
      const details = error.details || {};
      renderResultCard({ provider: item.provider, model: item.model, capturedAt: details.capturedAt, questionSet: details.questionSet || $("#captureQuestionSet").value || "v1", status: "failed", error: errorDetail(error), runId: details.runId });
      setGlobalStatus(`${item.model} 失败：${errorDetail(error)}`, "error");
    }
  }
  state.running = false; $("#runQueueBtn").disabled = false;
  $("#runStatus").textContent = `本轮完成 ${done}/${queue.length}${done < queue.length ? "（有失败，见下方详情）" : ""}`;
  if (done === queue.length) setGlobalStatus(`采集完成 ${done}/${queue.length}`);
}
async function addProvider(event) { event.preventDefault(); const id = $("#newProviderId").value.trim().toLowerCase(); const name = $("#newProviderName").value.trim(); const baseUrl = $("#newProviderUrl").value.trim(); const key = $("#newProviderKey").value.trim(); const status = $("#providerFormStatus"); if (!id || !name || !baseUrl) { setInline(status, "请完整填写 ID、显示名称和 API 根地址。", "error"); return; } try { await post("/api/providers", { id, name, baseUrl }); if (key) await post("/api/keys", { keys: { [id]: key } }); await loadProviders(); await loadKeyStatus(); $("#providerForm").reset(); setInline(status, `${name} 已登记，可以在上方测试 / 读取。`, "ok"); setGlobalStatus("新提供方已保存"); } catch (error) { setInline(status, `保存失败：${error.message}`, "error"); } }

function bind() {
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => goPage(button.dataset.page))); $$("[data-go]").forEach((button) => button.addEventListener("click", () => goPage(button.dataset.go))); $("#quickDiscoverBtn").addEventListener("click", () => goPage("discover"));
  $("#discoverProvider").addEventListener("change", (event) => { state.provider = event.target.value; $("#discoverProviderTitle").textContent = providerName(state.provider); }); $("#discoverBtn").addEventListener("click", () => discover().catch(() => {}));
  $("#archiveSearch").addEventListener("input", renderArchive); $("#archiveProviderFilter").addEventListener("change", renderArchive); $("#reloadArchiveBtn").addEventListener("click", () => loadEntries().catch((error) => setGlobalStatus(`档案读取失败：${error.message}`, "error"))); $("#runQueueBtn").addEventListener("click", runQueue); $("#clearQueueBtn").addEventListener("click", () => { state.queue = []; renderQueue(); renderModels(); }); $("#reloadRunsBtn").addEventListener("click", () => loadRuns().catch((error) => setGlobalStatus(`运行记录读取失败：${error.message}`, "error"))); $("#providerForm").addEventListener("submit", addProvider); $("#questionSetSelect").addEventListener("change", renderQuestionSetPage); $("#captureQuestionSet").addEventListener("change", () => setGlobalStatus(`采集将使用 ${questionSetLabel($("#captureQuestionSet").value)}`));
  $$("[data-close-modal]").forEach((node) => node.addEventListener("click", closeModal)); document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeModal(); });
  Promise.all([loadProviders(), loadKeyStatus(), loadEntries(), loadRuns(), loadQuestionSets()]).catch((error) => setGlobalStatus(`初始化失败：${error.message}`, "error")); renderQueue();
}
document.addEventListener("DOMContentLoaded", bind);
