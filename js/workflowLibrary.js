"use strict";

/* ============================================================
   ComfyUI 批处理任务管理工具 · 第十七步 · 本地工作流库
   上传工作流时自动将工作流存入 localStorage（key: workflowLibrary），
   左侧「第一步 · 上传工作流」面板上方（拖放区上方）显示已保存的工作流
   按钮列表，按钮上显示工作流名称：
   - 点击按钮 → 该工作流作为当前工作流加载（复用 app.js · handleFile 全链路：
     文件信息栏 / json-viewer / 第二步参数表单 / 提交按钮）；
   - 每个按钮旁有 ❌ → 从 localStorage 删除该工作流；
   - 同名上传时覆盖旧条目（以最新上传为准）。
   数据形态：数组 [{ name, time, workflow }]（保持插入顺序），
   本文件内 wfLibrary 为唯一事实源，页面由 renderWfLibraryChips 整体重渲染。
   ============================================================ */

const WF_LS_KEY = 'workflowLibrary';

/* ===================== 数据层：localStorage ===================== */

/* 从 localStorage 读取工作流库（损坏/缺失时回退空数组，不阻断页面） */
function loadWfLibrary() {
  try {
    const raw = localStorage.getItem(WF_LS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr)
      ? arr.filter(e => e && typeof e.name === 'string' &&
                        e.workflow && typeof e.workflow === 'object' && !Array.isArray(e.workflow))
      : [];
  } catch (e) {
    console.warn('[workflowLibrary] localStorage 中的工作流库解析失败，已重置为空：' + e.message);
    return [];
  }
}

/* 唯一事实源：内存中的数组对象 */
let wfLibrary = loadWfLibrary();

/* 写回 localStorage（唯一持久化入口，保存/删除后都经此持久化） */
function persistWfLibrary() {
  try {
    localStorage.setItem(WF_LS_KEY, JSON.stringify(wfLibrary));
  } catch (e) {
    console.warn('[workflowLibrary] 写入 localStorage 失败（可能超出配额）：' + e.message);
  }
}

/* 上传成功钩子（app.js · handleFile 调用）：同名覆盖，新名追加 */
function saveWorkflowToLibrary(name, workflow) {
  if (!name || !workflow || typeof workflow !== 'object') return;
  const idx = wfLibrary.findIndex(e => e.name === name);
  const entry = { name: name, time: new Date().toISOString(), workflow: workflow };
  if (idx >= 0) wfLibrary[idx] = entry; // 同名覆盖：以最新上传为准
  else wfLibrary.push(entry);
  persistWfLibrary();
  renderWfLibraryChips();
}

/* ❌ 删除：从 localStorage 移除该工作流，页面同步更新 */
function removeFromWfLibrary(name) {
  const before = wfLibrary.length;
  wfLibrary = wfLibrary.filter(e => e.name !== name);
  if (wfLibrary.length === before) return; // 未找到，不提示
  persistWfLibrary();
  renderWfLibraryChips();
  showMsg('🗑️ 已从本地工作流库删除：' + name + '（剩余 ' + wfLibrary.length + ' 个）', 'ok');
}

/* 点击按钮 → 作为当前工作流加载：由存储的工作流重建 File，
   复用 app.js · handleFile 全链路（校验 → 文件信息栏 → json-viewer → 表单生成）。
   重复保存同一工作流是幂等的（同名覆盖），不影响既有行为。 */
function loadWorkflowFromLibrary(name) {
  const entry = wfLibrary.find(e => e.name === name);
  if (!entry) return;
  const filename = /\.json$/i.test(entry.name) ? entry.name : entry.name + '.json';
  let file;
  try {
    file = new File([JSON.stringify(entry.workflow)], filename, { type: 'application/json' });
  } catch (e) {
    console.warn('[workflowLibrary] 重建 File 失败：' + e.message);
    return;
  }
  handleFile(file); // app.js：上传链路（含 saveWorkflowToLibrary 幂等覆盖）
}

/* ===================== 渲染：工作流按钮列表（数据驱动整体重渲染） ===================== */

const wfLibraryChipsEl = document.getElementById('wfLibraryChips');

function renderWfLibraryChips() {
  if (!wfLibraryChipsEl) return;
  wfLibraryChipsEl.innerHTML = '';
  for (const entry of wfLibrary) {
    const row = document.createElement('span');
    row.className = 'wf-chip-row';
    row.dataset.name = entry.name;

    // 名称按钮：点击后该工作流作为当前工作流加载
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wf-chip';
    chip.textContent = entry.name;
    chip.title = '点击加载该工作流：' + entry.name
      + (entry.time ? '（保存于 ' + new Date(entry.time).toLocaleString() + '）' : '');
    chip.addEventListener('click', () => loadWorkflowFromLibrary(entry.name));

    // 删除按钮 ❌：从 localStorage 删除该工作流
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn-task-del wf-del';
    del.title = '从本地工作流库（localStorage）删除：' + entry.name;
    del.textContent = '❌';
    del.addEventListener('click', () => removeFromWfLibrary(entry.name));

    row.append(chip, del);
    wfLibraryChipsEl.appendChild(row);
  }
}

/* 初始化：把 localStorage 中已有工作流渲染为按钮列表（刷新页面后恢复） */
renderWfLibraryChips();