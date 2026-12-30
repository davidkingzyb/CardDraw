"use strict";

/* ============================================================
   ComfyUI 批处理任务管理工具 · 第四步 · 开始任务与监控完成
   依赖：app.js（提供全局 tasks 数组、showMsg）
   ============================================================ */

/* ===================== 服务器地址配置 ===================== */
const serverUrlInput = document.getElementById('serverUrl');
const LS_KEY = 'comfyServerUrl';
const DEFAULT_SERVER = 'http://127.0.0.1:8188';

serverUrlInput.value = localStorage.getItem(LS_KEY) || DEFAULT_SERVER;
serverUrlInput.addEventListener('change', () => {
  const v = serverUrlInput.value.trim() || DEFAULT_SERVER;
  serverUrlInput.value = v;
  localStorage.setItem(LS_KEY, v);
});

/* 取当前服务器地址（去掉尾部 /），并派生 ws 地址 */
function serverBase() {
  return (serverUrlInput.value.trim() || DEFAULT_SERVER).replace(/\/+$/, '');
}
function wsBase() {
  return serverBase().replace(/^http/, 'ws');
}

/* ===================== 第七步 · /view 接口封装 ===================== */
/* GET <server>/view?filename=...&subfolder=...&type=...
   返回 Promise<Blob|null>：成功 resolve Blob；失败（404/网络/CORS）resolve null（静默降级）。
   末尾附加时间戳参数避免浏览器缓存串图。 */
function fetchViewMedia(filename, subfolder, type) {
  if (typeof fetch !== 'function') return Promise.resolve(null);
  const url = serverBase() + '/view?filename=' + encodeURIComponent(filename)
    + '&subfolder=' + encodeURIComponent(subfolder || '')
    + '&type=' + encodeURIComponent(type || 'input')
    + '&_=' + Date.now();
  return fetch(url).then(r => (r.ok ? r.blob() : null)).catch(() => null);
}

/* ===================== 第十步 · /upload/image 接口封装 ===================== */
/* POST <server>/upload/image，multipart FormData：image=<文件>, type=input[, subfolder=...]
   ComfyUI 将文件保存到 input 目录（同名时服务器可能自动重命名）。
   返回 Promise<{name, subfolder, type}|null>：成功 resolve 服务器响应（以 name 为准）；
   失败（网络/CORS/非 2xx）resolve null（静默降级，调用方自行提示）。 */
function uploadImage(file, subfolder) {
  if (typeof fetch !== 'function' || typeof FormData !== 'function') {
    return Promise.resolve(null);
  }
  const fd = new FormData();
  fd.append('image', file, file.name);
  fd.append('type', 'input');
  if (subfolder) fd.append('subfolder', subfolder);
  return fetch(serverBase() + '/upload/image', { method: 'POST', body: fd })
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
}

/* 输出预览 URL 缓存：key -> Promise<objectURL|null>。
   任务列表为数据驱动整体重渲染（renderTaskTabs），缓存避免重渲染时重复请求 /view；
   输出文件内容不变，缓存安全。 */
const mediaUrlCache = new Map();
function fetchViewMediaUrl(filename, subfolder, type) {
  const key = (type || 'input') + '|' + (subfolder || '') + '|' + filename;
  if (!mediaUrlCache.has(key)) {
    mediaUrlCache.set(key, fetchViewMedia(filename, subfolder, type).then(blob =>
      blob ? URL.createObjectURL(blob) : null));
  }
  return mediaUrlCache.get(key);
}

/* ===================== 运行状态 ===================== */
const btnRun = document.getElementById('btnRun');
const btnPause = document.getElementById('btnPause');
const runProgress = document.getElementById('runProgress');

let running = false;          // 是否正在串行执行
let paused = false;           // 第十六步：已暂停（等待用户点击恢复）
let pauseRequested = false;   // 第十六步：用户已点击暂停，等待主循环响应
let resumeFrom = 0;           // 第十六步：恢复执行时应（重新）执行的任务下标（0 起）
let clientId = '';            // 本次运行的客户端 ID
let ws = null;               // 当前 WebSocket
let currentPromptId = null;  // 当前正在执行的任务 prompt_id
let currentTaskIndex = -1;   // 当前任务在数组中的下标（0 起）
let settleCurrent = null;     // 当前任务的终态回调（成功/失败）
let collectedOutputs = [];    // 当前任务从 ws executed 消息聚合到的输出文件

/* ===================== 任务标签状态样式 ===================== */
/* 状态一律经 app.js 的 setTaskState 写入任务对象（数据源），再整体重渲染任务列表；
   页面不再直接操作 chip DOM，保证页面与 tasks 数组始终同步 */

/* ===================== 错误信息提取 ===================== */

/* execution_error / execution_interrupted 消息体 → 可读错误描述 */
function describeExecError(d) {
  const parts = [];
  if (d.node_id !== undefined && d.node_id !== null) {
    parts.push('节点 #' + d.node_id + (d.node_type ? '（' + d.node_type + '）' : ''));
  }
  if (d.exception_type) parts.push(d.exception_type);
  if (d.exception_message) parts.push(String(d.exception_message));
  if (d.trace_back && d.trace_back.length) {
    // 取堆栈末行（通常是真正的报错位置）
    const line = d.trace_back[d.trace_back.length - 1];
    parts.push(typeof line === 'string' ? line : JSON.stringify(line));
  }
  if (!parts.length) return '执行被中断/失败（无详细信息）';
  return parts.join('：');
}

/* POST /prompt 被服务器拒绝（res.error / res.node_errors）→ 可读错误描述 */
function describeSubmitRejection(res) {
  const parts = [];
  if (res.error) {
    parts.push(typeof res.error === 'string' ? res.error : JSON.stringify(res.error));
  }
  if (res.node_errors) {
    for (const [nid, errs] of Object.entries(res.node_errors)) {
      const list = Array.isArray(errs) ? errs : [errs];
      for (const e of list) {
        if (typeof e === 'string') parts.push('节点 #' + nid + '：' + e);
        else if (e && Array.isArray(e.errors)) {
          parts.push('节点 #' + nid + '：' + e.errors
            .map(x => (x.message || x.type || JSON.stringify(x)) + (x.details ? '（' + x.details + '）' : ''))
            .join('；'));
        } else if (e && (e.message || e.type)) {
          parts.push('节点 #' + nid + '：' + (e.type ? e.type + '：' : '') + (e.message || ''));
        } else {
          parts.push('节点 #' + nid + '：' + JSON.stringify(e));
        }
      }
    }
  }
  return parts.join('\n') || '未知错误（详见浏览器控制台）';
}

/* 成功完成后拉取 GET /history/{prompt_id}，提取输出文件（图片/视频等）路径 */
async function fetchTaskOutputs(promptId) {
  try {
    const r = await fetch(serverBase() + '/history/' + encodeURIComponent(promptId));
    if (!r.ok) return [];
    const hist = await r.json();
    const entry = hist[promptId];
    if (!entry || !entry.outputs) return [];
    const outputs = [];
    for (const nodeId of Object.keys(entry.outputs)) {
      for (const out of entry.outputs[nodeId] || []) {
        if (out && out.filename) {
          outputs.push({
            filename: out.filename,
            subfolder: out.subfolder || '',
            type: out.type || 'output',
            name: (out.subfolder ? out.subfolder + '/' : '') + out.filename,
          });
        }
      }
    }
    return outputs;
  } catch (e) {
    console.warn('拉取输出历史失败：', e);
    return [];
  }
}

/* ===================== 进度显示（按钮旁边） ===================== */
function showProgress(text) {
  runProgress.textContent = text || '';
}

/* ===================== WebSocket ===================== */
function openSocket() {
  return new Promise((resolve, reject) => {
    let sock;
    try {
      sock = new WebSocket(wsBase() + '/ws?clientId=' + clientId);
    } catch (e) { reject(e); return; }
    const timer = setTimeout(() => { try { sock.close(); } catch (e) {} reject(new Error('WebSocket 连接超时')); }, 8000);
    sock.onopen = () => { clearTimeout(timer); resolve(sock); };
    sock.onerror = () => { clearTimeout(timer); reject(new Error('WebSocket 连接失败（检查服务器地址/CORS）')); };
    sock.onmessage = onWsMessage;
    sock.onclose = onWsClose;
  });
}

/* 服务器推送消息：progress / execution_success / execution_error / execution_interrupted / status */
function onWsMessage(evt) {
  let m;
  try { m = JSON.parse(evt.data); } catch (e) { return; }
  const d = m.data || {};

  if (m.type === 'progress' && d.prompt_id === currentPromptId) {
    const max = d.max || 0;
    const pct = max ? '（' + Math.round((d.value / max) * 100) + '%）' : '';
    showProgress('⏳ 任务 ' + (currentTaskIndex + 1) + '/' + tasks.length +
                 ' · ' + d.value + '/' + max + pct);
    return;
  }

  // 第八步：executed 消息自带输出文件列表（images/gifs/videos/audio...），
  // 这是最可靠的输出来源（不依赖 /history 接口）。按 prompt_id 匹配当前任务聚合。
  if (m.type === 'executed') {
    if (d.prompt_id === currentPromptId && d.output && typeof d.output === 'object') {
      if (!Array.isArray(collectedOutputs)) collectedOutputs = [];
      for (const kind of Object.keys(d.output)) {
        const list = d.output[kind];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item && item.filename) {
            collectedOutputs.push({
              filename: item.filename,
              subfolder: item.subfolder || '',
              type: item.type || kind,
              kind: kind, // 保留 ComfyUI 输出的类别（images/videos/audio…），文件名扩展名异常时作为预览兼容判断
              name: (item.subfolder ? item.subfolder + '/' : '') + item.filename,
            });
          }
        }
      }
    }
    return;
  }

  if (d.prompt_id !== currentPromptId || !settleCurrent) return;

  if (m.type === 'execution_success') {
    settleCurrent('ok');
  } else if (m.type === 'execution_interrupted' && pauseRequested) {
    // 第十六步：暂停请求导致的中断 → 任务标为「已暂停」（而非失败），主循环退出等待
    setTaskState(currentTaskIndex + 1, 'paused', '⏸️ 已暂停（恢复执行时将从头重跑）');
    settleCurrent('paused');
  } else if (m.type === 'execution_error' || m.type === 'execution_interrupted') {
    // 失败原因同时：1）打印到控制台 2）显示在对应任务按钮下方
    const desc = describeExecError(d);
    console.error('[任务 ' + (currentTaskIndex + 1) + '] 执行失败：', m);
    setTaskStatus(currentTaskIndex + 1, '❌ ' + desc, false);
    settleCurrent('fail');
  }
}

function onWsClose() {
  // 连接在任务执行中断开：视为当前任务失败（若已请求暂停则视为暂停）
  if (running && settleCurrent) settleCurrent(pauseRequested ? 'paused' : 'fail');
}

/* ===================== 提交单个任务（POST /prompt） ===================== */
function submitPrompt(workflow) {
  return fetch(serverBase() + '/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
  }).then(r => r.json());
}

/* 等待当前任务到达终态（成功/失败/校验错误由调用方处理） */
function waitTerminal() {
  return new Promise(resolve => { settleCurrent = resolve; });
}

/* ===================== 第十六步 · 暂停与恢复执行 =====================
   ComfyUI Server API 没有真正的暂停/恢复接口（仅有 POST /interrupt 中断当前执行，
   中断不可恢复）。因此暂停语义定义在任务队列层：
   - 暂停：调用 /interrupt 中断当前任务（标为 paused，恢复时从头重跑），并停止提交后续任务；
   - 恢复：从被中断的任务开始重新提交，继续串行执行后续任务。 */

/* 中断当前正在执行的 prompt（暂停请求时调用；失败静默，主循环兜底） */
function interruptCurrent() {
  if (!currentPromptId) return;
  fetch(serverBase() + '/interrupt', { method: 'POST' })
    .catch(e => console.warn('调用 /interrupt 失败：', e));
}

/* 用户点击暂停：标记暂停请求；若有任务正在执行则请求服务器中断 */
function requestPause() {
  if (!running || pauseRequested) return;
  pauseRequested = true;
  btnPause.disabled = true;
  btnPause.textContent = '⏸️ 暂停中…';
  showProgress('⏸️ 正在暂停：中断当前执行…');
  interruptCurrent();
  // 若此刻无 prompt 在执行（如正在提交/网络等待），主循环的任务间检查会响应暂停
}

/* 串行主循环：从 startIndex 开始逐任务执行；暂停请求时在中断点退出并保留恢复位置 */
async function executeTasks(startIndex) {
  let ok = 0, failCount = 0;

  for (let i = startIndex; i < tasks.length; i++) {
    resumeFrom = i;                 // 记录当前位置：若在此处暂停，恢复时从本任务重跑
    if (pauseRequested) break;      // 暂停请求 → 退出循环，不再提交后续任务
    currentTaskIndex = i;
    currentPromptId = null;
    settleCurrent = null;
    collectedOutputs = []; // 每个任务独立聚合 executed 输出
    const task = tasks[i];
    setTaskState(task.id, 'running', ''); // 写入任务对象并整体重渲染（同时清空旧状态）
    btnRun.textContent = '⏳ 执行中 (' + (i + 1) + '/' + tasks.length + ')';
    showProgress('⏳ 任务 ' + (i + 1) + '/' + tasks.length + ' · 提交中…');

    let success = false;
    let wasPaused = false;
    let submittedPromptId = null;
    try {
      const res = await submitPrompt(task.workflow);
      if (res.error || (res.node_errors && Object.keys(res.node_errors).length)) {
        // 校验失败：控制台打印 + 显示在任务按钮下方
        console.error('[任务 ' + task.id + '] 提交被服务器拒绝：', res.error, res.node_errors);
        setTaskStatus(task.id, '❌ 提交被服务器拒绝：\n' + describeSubmitRejection(res), false);
        success = false;
      } else {
        currentPromptId = res.prompt_id;
        submittedPromptId = res.prompt_id;
        // 提交等待期间用户已点暂停 → 立即中断，不让该任务跑完
        if (pauseRequested) interruptCurrent();
        const result = await waitTerminal(); // 'ok' | 'fail' | 'paused'
        wasPaused = result === 'paused';
        success = result === 'ok';
        if (!success && !wasPaused && task.status !== 'fail') {
          // ws 断开等未给出具体原因的失败
          setTaskState(task.id, 'fail', '❌ 任务失败：连接中断');
        }
      }
    } catch (e) {
      // 网络/跨域错误：控制台打印 + 显示在任务按钮下方
      console.error('[任务 ' + task.id + '] 请求失败（检查服务器地址/CORS）：', e);
      setTaskStatus(task.id, '❌ 请求失败（检查服务器地址/CORS）：' + e.message, false);
      success = false;
    }

    settleCurrent = null;
    currentPromptId = null;
    if (wasPaused) {
      // 暂停中断的任务：标为 paused（恢复执行时将重新提交、从头执行）
      setTaskState(task.id, 'paused', '⏸️ 已暂停（恢复执行时将从头重跑）');
      break;
    }
    setTaskState(task.id, success ? 'ok' : 'fail', task.statusText);
    if (success) {
      ok++;
      // 成功：优先用 ws executed 消息聚合的输出；为空时回退 /history 拉取
      const fromWs = collectedOutputs || [];
      collectedOutputs = [];
      const outputs = fromWs.length ? fromWs : await fetchTaskOutputs(submittedPromptId);
      setTaskOutputs(task.id, outputs);
    } else {
      failCount++;
    }
  }

  if (pauseRequested) {
    finishRunPaused(ok, failCount);
  } else {
    finishRun(ok, failCount, tasks.length, null);
  }
}

/* ===================== 串行执行主流程 ===================== */
async function runAll() {
  if (running || paused) return;
  if (!tasks.length) {
    showMsg('⚠️ 任务数组为空，请先点击「🚀 提交」生成任务', 'error');
    return;
  }

  running = true;
  pauseRequested = false;
  paused = false;
  clientId = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'web-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  btnRun.disabled = true;
  btnRun.textContent = '⏳ 执行中 (0/' + tasks.length + ')';
  btnPause.disabled = false;
  btnPause.textContent = '⏸️ 暂停';

  // 建立 WebSocket（先连后提交，避免漏掉 progress 消息）
  try {
    ws = await openSocket();
  } catch (e) {
    console.error('WebSocket 连接失败：', e);
    finishRun(0, tasks.length, 0, '❌ WebSocket 连接失败：' + e.message);
    return;
  }

  await executeTasks(0);
}

function finishRun(ok, failCount, total, errorMsg) {
  running = false;
  pauseRequested = false;
  currentTaskIndex = -1;
  currentPromptId = null;
  settleCurrent = null;
  collectedOutputs = [];
  if (ws) { try { ws.close(); } catch (e) {} ws = null; }
  btnRun.disabled = false;
  btnRun.textContent = '▶️ 开始任务';
  btnPause.disabled = true;
  btnPause.textContent = '⏸️ 暂停';
  if (errorMsg) {
    showProgress(errorMsg);
    showMsg(errorMsg, 'error');
  } else {
    showProgress(ok === total ? '✅ 全部完成（' + ok + '/' + total + '）'
                              : '完成：成功 ' + ok + ' / 失败 ' + failCount + '（共 ' + total + '）');
    showMsg(ok === total
      ? '✅ 全部任务执行成功（' + ok + '/' + total + '），输出文件路径见各任务下方'
      : '⚠️ 执行完毕：成功 ' + ok + '，失败 ' + failCount + '（失败原因见各任务按钮下方）',
      ok === total ? 'ok' : 'error');
  }
}

/* 暂停收尾：保留恢复位置（resumeFrom），等待用户点击「▶️ 恢复执行」 */
function finishRunPaused(ok, failCount) {
  running = false;
  pauseRequested = false;
  paused = true;
  currentTaskIndex = -1;
  currentPromptId = null;
  settleCurrent = null;
  collectedOutputs = [];
  if (ws) { try { ws.close(); } catch (e) {} ws = null; }
  btnRun.disabled = true; // 暂停期间不能重新开始，只能恢复
  btnRun.textContent = '⏸️ 已暂停';
  btnPause.disabled = false;
  btnPause.textContent = '▶️ 恢复执行';
  showProgress('⏸️ 已暂停（成功 ' + ok + ' / 失败 ' + failCount + '）· 点击「▶️ 恢复执行」继续');
  showMsg('⏸️ 已暂停：被中断的任务将在恢复执行时从头重跑', 'ok');
}

/* 恢复执行：从 resumeFrom 指向的任务开始重新串行执行（被中断的任务从头重跑） */
async function resumeRun() {
  if (!paused || running) return;
  const from = Math.min(resumeFrom, Math.max(tasks.length - 1, 0));
  paused = false;
  pauseRequested = false;
  running = true;
  btnRun.disabled = true;
  btnRun.textContent = '⏳ 执行中 (' + (from + 1) + '/' + tasks.length + ')';
  btnPause.disabled = true;
  btnPause.textContent = '⏸️ 暂停';
  try {
    ws = await openSocket();
  } catch (e) {
    console.error('WebSocket 连接失败：', e);
    finishRun(0, 0, tasks.length, '❌ WebSocket 连接失败：' + e.message);
    return;
  }
  await executeTasks(from);
}

btnRun.addEventListener('click', runAll);
btnPause.addEventListener('click', () => {
  if (paused) resumeRun();
  else if (running) requestPause();
});
