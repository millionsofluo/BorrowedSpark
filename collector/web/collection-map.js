const collectionMapState = { loading: false, refreshing: new Set(), errors: new Map(), loadError: "" };

function collectionModelKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

function collectionModelStatus(provider, model, entries, runs) {
  const keys = new Set([model.id, model.name].filter(Boolean).map(collectionModelKey).filter(Boolean));
  const recent = runs.filter((run) => run.provider === provider.id && run.model === model.id);
  const linkedPaths = new Set(recent.map((run) => run.archivePath).filter(Boolean));
  const matches = entries.filter((entry) => linkedPaths.has(entry.path) || keys.has(collectionModelKey(entry.model)));
  const answer = recent.find((run) => typeof run.content === "string" && run.content.trim());
  const latest = recent[0];
  const status = matches.length ? "archived" : answer ? "pending" : latest?.status === "failed" ? "failed" : "missing";
  return { matches, answer, latest, status };
}

async function loadCollectionMap() {
  collectionMapState.loading = true;
  collectionMapState.loadError = "";
  renderCollectionMap();
  try {
    const [providers, entries, runs] = await Promise.all([getJSON("/api/providers"), getJSON("/api/entries"), getJSON("/api/runs")]);
    state.providers = providers.providers || [];
    state.entries = entries.entries || [];
    const selected = new Set(state.runs.filter((run) => run.selected).map((run) => run.id));
    state.runs = sortRunsNewestFirst((runs.runs || []).map((run) => ({ ...run, selected: selected.has(run.id) })));
  } catch (error) {
    collectionMapState.loadError = `读取失败：${error.message}。当前保留上次显示的数据，请重试。`;
  } finally {
    collectionMapState.loading = false;
    renderCollectionMap();
  }
}

async function refreshCollectionModels(providerIds) {
  const ids = providerIds.filter((id) => !collectionMapState.refreshing.has(id));
  ids.forEach((id) => { collectionMapState.refreshing.add(id); collectionMapState.errors.delete(id); });
  renderCollectionMap();
  await Promise.all(ids.map(async (id) => {
    try {
      const data = await post("/api/models", { provider: id, key: providerKey(id) });
      const provider = state.providers.find((item) => item.id === id);
      if (provider) { provider.models = data.models || []; provider.modelCount = provider.models.length; provider.checkedAt = new Date().toISOString(); }
    } catch (error) {
      collectionMapState.errors.set(id, error.message);
    } finally {
      collectionMapState.refreshing.delete(id);
      renderCollectionMap();
    }
  }));
}

function renderCollectionMap() {
  const root = $("#collectionMapProviders");
  if (!root) return;
  const query = ($("#collectionMapSearch").value || "").trim().toLowerCase();
  const filter = $("#collectionMapFilter").value;
  const groups = state.providers.map((provider) => ({ provider, rows: (provider.models || []).map((model) => ({ model, ...collectionModelStatus(provider, model, state.entries, state.runs) })) }));
  const allRows = groups.flatMap((group) => group.rows);
  $("#mapApiCount").textContent = groups.length;
  $("#mapModelCount").textContent = allRows.length;
  $("#mapAnswerCount").textContent = allRows.filter((row) => row.status === "archived").length;
  $("#mapMissingCount").textContent = allRows.filter((row) => row.status !== "archived").length;
  const message = $("#collectionMapMessage");
  message.textContent = collectionMapState.loadError || (collectionMapState.loading ? "正在核对 API 清单与本地回答…" : "显示最近读取的模型清单。重新读取只查询模型列表，不自动生成回答。");
  message.className = `inline-message ${collectionMapState.loadError ? "error" : ""}`;
  $("#reloadCollectionMapBtn").disabled = collectionMapState.loading || collectionMapState.refreshing.size > 0;
  const configured = state.providers.filter((provider) => provider.configured || providerKey(provider.id));
  $("#refreshCollectionModelsBtn").disabled = !configured.length || collectionMapState.loading || collectionMapState.refreshing.size > 0;
  root.replaceChildren();
  let visibleRows = 0;
  for (const { provider, rows } of groups) {
    const providerMatches = `${provider.name} ${provider.baseUrl} ${provider.id}`.toLowerCase().includes(query);
    const visible = rows.filter((row) => (providerMatches || `${row.model.id} ${row.model.name || ""}`.toLowerCase().includes(query)) && (!filter || (filter === "unarchived" ? row.status !== "archived" : row.status === filter)));
    if (rows.length && !visible.length) continue;
    if (!rows.length && (filter || !providerMatches)) continue;
    visibleRows += visible.length;
    const section = document.createElement("section"); section.className = "surface map-provider";
    const heading = document.createElement("header"); heading.className = "map-provider-heading";
    const title = document.createElement("div");
    const name = document.createElement("h2"); name.textContent = provider.name;
    const address = document.createElement("code"); address.className = "map-api-address"; address.textContent = provider.baseUrl || "未设置 API 地址";
    const info = document.createElement("p"); info.className = "map-provider-meta";
    const archived = rows.filter((row) => row.status === "archived").length;
    info.textContent = `${provider.configured ? "密钥已配置" : "未保存密钥"} · ${rows.length} 个模型 · ${archived} 个已有归档 · 清单${provider.checkedAt ? `读取于 ${new Date(provider.checkedAt).toLocaleString()}` : "尚未读取"}`;
    title.append(name, address, info);
    const refresh = document.createElement("button"); refresh.type = "button"; refresh.className = "small-button";
    const busy = collectionMapState.refreshing.has(provider.id);
    refresh.textContent = busy ? "正在读取…" : "重新读取模型";
    refresh.disabled = busy || !(provider.configured || providerKey(provider.id));
    refresh.onclick = () => refreshCollectionModels([provider.id]);
    const coverage = document.createElement("div"); coverage.className = "map-coverage";
    const fraction = document.createElement("strong"); fraction.textContent = `${archived} / ${rows.length}`;
    const caption = document.createElement("span"); caption.textContent = "模型已有归档";
    const meter = document.createElement("progress"); meter.max = Math.max(1, rows.length); meter.value = archived; meter.setAttribute("aria-label", `${provider.name} 归档覆盖`);
    coverage.append(fraction, caption, meter);
    const tools = document.createElement("div"); tools.className = "map-provider-tools"; tools.append(coverage, refresh);
    heading.append(title, tools); section.append(heading);
    if (collectionMapState.errors.has(provider.id)) {
      const error = document.createElement("p"); error.className = "inline-message error";
      error.textContent = `读取失败，保留上次清单。${collectionMapState.errors.get(provider.id)}`; section.append(error);
    }
    if (!rows.length) {
      const empty = document.createElement("p"); empty.className = "empty-state";
      empty.textContent = provider.checkedAt ? "上次读取返回空模型清单，可重新读取。" : provider.configured ? "尚未读取模型，请点击“重新读取模型”。" : "尚未配置密钥，请先到 API 配置页面设置。";
      section.append(empty);
    } else {
      const grid = document.createElement("div"); grid.className = "map-model-grid";
      grid.setAttribute("aria-label", `${provider.name} 模型网格`);
      for (const row of visible) {
        const tile = document.createElement("article"); tile.className = `map-model-tile ${row.status}`; tile.setAttribute("aria-label", row.model.id);
        const badge = document.createElement("span"); badge.className = `map-status ${row.status}`;
        badge.textContent = ({ archived: "已有归档回答", pending: "本机回答 · 待归档", failed: "最近采集失败", missing: "暂无归档" })[row.status];
        const id = document.createElement("h3"); id.className = "map-model-name"; id.textContent = row.model.id;
        const detail = document.createElement("p"); detail.className = "map-record-detail";
        detail.textContent = row.matches.length ? `${row.matches.length} 份 · ${row.matches[0].date || "时间未知"}` : row.answer ? `本机运行 #${row.answer.id}` : row.latest ? `运行 #${row.latest.id} · ${row.latest.capturedAt}` : "仓库无匹配档案，最近运行无回答";
        const buttons = document.createElement("div"); buttons.className = "map-tile-actions";
        if (row.matches.length || row.answer) {
          const view = document.createElement("button"); view.type = "button"; view.className = "small-button"; view.textContent = "查看回答";
          view.onclick = () => row.matches.length ? openEntry(row.matches[0]).catch((error) => setGlobalStatus(`回答读取失败：${error.message}`, "error")) : showRun(row.answer); buttons.append(view);
        } else if (row.latest) {
          const view = document.createElement("button"); view.type = "button"; view.className = "small-button"; view.textContent = "查看失败"; view.onclick = () => showRun(row.latest); buttons.append(view);
        }
        const queued = state.queue.filter((item) => item.provider === provider.id && item.model === row.model.id).length;
        const add = document.createElement("button"); add.type = "button"; add.className = "row-capture"; add.textContent = queued ? `再加入（队列 ${queued}）` : row.status === "archived" ? "再次采集" : "加入队列";
        add.onclick = () => {
          state.queue.push({ queueId: `${Date.now()}-${Math.random().toString(36).slice(2)}`, provider: provider.id, model: row.model.id, reasoning: reasoningLabel(row.model).label, status: "queued", selected: false, result: null, error: "" });
          renderQueue(); renderCollectionMap(); setGlobalStatus(`${provider.name} / ${row.model.id} 已加入采集队列`);
        };
        buttons.append(add); tile.append(badge, id, detail, buttons); grid.append(tile);
      }
      section.append(grid);
    }
    root.append(section);
  }
  $("#collectionMapResultCount").textContent = `显示 ${visibleRows} / ${allRows.length} 个 API 模型项`;
  if (!root.children.length) { const empty = document.createElement("p"); empty.className = "empty-state"; empty.textContent = collectionMapState.loading ? "正在读取…" : "没有匹配的 API 或模型。"; root.append(empty); }
}
