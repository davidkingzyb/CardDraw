#!/usr/bin/env node
"use strict";

/* ============================================================
   ComfyUI 批处理 · 独立 Node 脚本（零依赖，Node >= 18，建议 22+）
   职责：
     1. 上传图片到 ComfyUI input 目录（POST /upload/image，multipart）
     2. 读取 API 格式工作流 JSON，把其中引用的旧图片名替换为上传后的实际文件名
     3. 串行提交任务（POST /prompt），WebSocket 监控进度与终态
     4. 全部执行完成后，把任务列表（含状态/错误/输出清单）保存到 task 目录
        （格式与页面「导出任务」一致，可被 index.html 导入）
   用法示例见 --help。本脚本不依赖项目内任何其它文件，可单独拷贝使用。
   ============================================================ */

const fs = require('fs');
const path = require('path');

/* ===================== 参数解析 ===================== */
function usage() {
  console.log(`ComfyUI 批处理独立脚本

用法：
  node comfyui_batch.cjs [选项]

选项：
  --server <url>            ComfyUI 服务器地址（默认：环境变量 COMFY_SERVER 或 http://127.0.0.1:8188）
  --upload <本地路径>       上传图片到 input 目录，可重复多次。
                            支持改名：--upload 本地/a.png=入图名.png（远端文件名）
  --workflow <api.json>     待提交的 API 格式工作流 JSON（节点ID→class_type），可重复多次，
                            多个工作流按顺序串行执行
  --task-dir <目录>         任务列表保存目录（默认：<脚本上级目录>/task）
  --out <文件名>            任务列表文件名（默认：tasks_<时间戳>.json）
  --help                    显示本帮助

说明：
  - 工作流 JSON 中凡与上传图片「原文件名」完全相等的字符串值，会被自动替换为
    服务器实际保存的文件名（ComfyUI 同名上传可能自动重命名，替换保证一致）。
  - 任务列表输出格式与 index.html 页面「导出任务」完全一致，可直接导入页面查看。
  - 退出码：全部任务成功 = 0；有失败 = 1。`);
}

function parseArgs(argv) {
  const cfg = {
    server: process.env.COMFY_SERVER || 'http://127.0.0.1:8188',
    uploads: [],      // {local, remote}
    workflows: [],    // 文件路径
    taskDir: path.join(__dirname, '..', 'task'),
    out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { usage(); process.exit(0); }
    else if (a === '--server') cfg.server = (argv[++i] || '').trim() || cfg.server;
    else if (a === '--upload') {
      const v = argv[++i];
      if (!v) throw new Error('--upload 缺少参数');
      const eq = v.indexOf('=');
      if (eq > 0) cfg.uploads.push({ local: v.slice(0, eq), remote: v.slice(eq + 1) });
      else cfg.uploads.push({ local: v, remote: null });
    }
    else if (a === '--workflow') {
      const v = argv[++i];
      if (!v) throw new Error('--workflow 缺少参数');
      cfg.workflows.push(v);
    }
    else if (a === '--task-dir') cfg.taskDir = argv[++i] || cfg.taskDir;
    else if (a === '--out') cfg.out = argv[++i] || cfg.out;
    else throw new Error('未知参数：' + a + '（--help 查看用法）');
  }
  if (!cfg.workflows.length) throw new Error('至少需要指定一个 --workflow');
  cfg.server = cfg.server.replace(/\/+$/, '');
  return cfg;
}

/* ===================== ComfyUI 接口封装 ===================== */
function wsBase(server) { return server.replace(/^http/, 'ws'); }

/* POST <server>/upload/image（multipart），返回 Promise<{name,subfolder,type}>，失败抛错 */
async function uploadImage(server, file) {
  const buf = fs.readFileSync(file);
  const fd = new FormData();
  fd.append('image', new Blob([buf]), path.basename(file));
  fd.append('type', 'input');
  const res = await fetch(server + '/upload/image', { method: 'POST', body: fd });
  if (!res.ok) throw new Error('上传失败 HTTP ' + res.status + '：' + (await res.text()).slice(0, 300));
  return res.json(); // {name, subfolder, type}
}

/* POST <server>/prompt，返回服务器 JSON（可能含 error / node_errors） */
async function submitPrompt(server, workflow, clientId) {
  const res = await fetch(server + '/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
  });
  return res.json();
}

/* GET <server>/history/{prompt_id}，返回输出文件列表（兜底用） */
async function fetchTaskOutputs(server, promptId) {
  try {
    const res = await fetch(server + '/history/' + encodeURIComponent(promptId));
    if (!res.ok) return [];
    const hist = await res.json();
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
    console.warn('[warn] 拉取输出历史失败：' + e.message);
    return [];
  }
}

/* execution_error / execution_interrupted 消息体 → 可读错误描述 */
function describeExecError(d) {
  const parts = [];
  if (d.node_id !== undefined && d.node_id !== null) {
    parts.push('节点 #' + d.node_id + (d.node_type ? '（' + d.node_type + '）' : ''));
  }
  if (d.exception_type) parts.push(d.exception_type);
  if (d.exception_message) parts.push(String(d.exception_message));
  if (d.trace_back && d.trace_back.length) {
    const line = d.trace_back[d.trace_back.length - 1];
    parts.push(typeof line === 'string' ? line : JSON.stringify(line));
  }
  if (!parts.length) return '执行被中断/失败（无详细信息）';
  return parts.join('：');
}

/* POST /prompt 被服务器拒绝 → 可读错误描述 */
function describeSubmitRejection(res) {
  const parts = [];
  if (res.error) parts.push(typeof res.error === 'string' ? res.error : JSON.stringify(res.error));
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
  return parts.join('\n') || '未知错误（详见服务器日志）';
}

/* ===================== 工作流图片名替换 ===================== */
/* 深度遍历工作流对象，凡字符串值与 renameMap 的键完全相等 → 替换为对应的新文件名 */
function patchWorkflowNames(obj, renameMap) {
  let count = 0;
  function walk(v) {
    if (typeof v === 'string') {
      if (Object.prototype.hasOwnProperty.call(renameMap, v)) { count++; return renameMap[v]; }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v)) out[k] = walk(v[k]);
      return out;
    }
    return v;
  }
  const patched = walk(obj);
  return { workflow: patched, count };
}

/* ===================== WebSocket 监控 ===================== */
/* 返回 { connect, close, onSubmit(promptId), settle } —— onSubmit 后由 settle promise 等待终态 */
function createMonitor(server, clientId, onProgress) {
  let ws = null;
  let currentPromptId = null;
  let settleCurrent = null;
  let collectedOutputs = [];
  let failInfo = null;
  let interrupted = false;

  function onMessage(evt) {
    let m;
    try { m = JSON.parse(evt.data); } catch (e) { return; }
    const d = m.data || {};
    if (m.type === 'progress' && d.prompt_id === currentPromptId) {
      const max = d.max || 0;
      const pct = max ? '（' + Math.round((d.value / max) * 100) + '%）' : '';
      onProgress(d.value + '/' + max + pct);
      return;
    }
    if (m.type === 'executed' && d.prompt_id === currentPromptId && d.output && typeof d.output === 'object') {
      for (const kind of Object.keys(d.output)) {
        const list = d.output[kind];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item && item.filename) {
            collectedOutputs.push({
              filename: item.filename,
              subfolder: item.subfolder || '',
              type: item.type || kind,
              kind: kind,
              name: (item.subfolder ? item.subfolder + '/' : '') + item.filename,
            });
          }
        }
      }
      return;
    }
    if (d.prompt_id !== currentPromptId || !settleCurrent) return;
    if (m.type === 'execution_success') {
      const s = settleCurrent; settleCurrent = null;
      s({ ok: true });
    } else if (m.type === 'execution_error' || m.type === 'execution_interrupted') {
      failInfo = describeExecError(d);
      interrupted = m.type === 'execution_interrupted';
      const s = settleCurrent; settleCurrent = null;
      s({ ok: false });
    }
  }

  return {
    connect() {
      return new Promise((resolve, reject) => {
        try { ws = new WebSocket(wsBase(server) + '/ws?clientId=' + clientId); }
        catch (e) { reject(e); return; }
        const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('WebSocket 连接超时')); }, 8000);
        ws.onopen = () => { clearTimeout(timer); resolve(); };
        ws.onerror = () => { clearTimeout(timer); reject(new Error('WebSocket 连接失败（检查服务器地址）')); };
        ws.onmessage = onMessage;
        ws.onclose = () => {
          // 连接断开时若有任务在等待终态，视为失败
          if (settleCurrent) { const s = settleCurrent; settleCurrent = null; s({ ok: false, closed: true }); }
        };
      });
    },
    track(promptId) {
      currentPromptId = promptId;
      failInfo = null;
      interrupted = false;
      collectedOutputs = [];
      return new Promise(resolve => { settleCurrent = resolve; });
    },
    getOutputs() { return collectedOutputs; },
    getFailInfo() { return failInfo; },
    wasInterrupted() { return interrupted; },
    close() { try { if (ws) ws.close(); } catch (e) {} ws = null; },
  };
}

/* ===================== 主流程 ===================== */
async function main() {
  const cfg = parseArgs(process.argv.slice(2));
  const server = cfg.server;
  console.log('[cfg] 服务器：' + server);

  /* 1) 上传图片 */
  const renameMap = {}; // 原文件名 -> 服务器实际文件名
  for (const up of cfg.uploads) {
    if (!fs.existsSync(up.local)) throw new Error('上传图片不存在：' + up.local);
    const localName = path.basename(up.local);
    process.stdout.write('[upload] ' + localName + ' → ');
    const r = await uploadImage(server, up.local);
    if (!r || !r.name) throw new Error('上传失败（服务器无响应）：' + localName);
    // 显式指定远端名时以指定名为准（覆盖服务器返回值，仅用于日志展示一致）
    const remoteName = up.remote || r.name;
    if (r.name !== localName) renameMap[localName] = r.name;
    console.log('完成，服务器文件名：' + r.name + (r.subfolder ? '（子目录 ' + r.subfolder + '）' : ''));
  }

  /* 2) 读取工作流并替换图片名 */
  const jobs = [];
  for (const file of cfg.workflows) {
    if (!fs.existsSync(file)) throw new Error('工作流文件不存在：' + file);
    let wf;
    try { wf = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw new Error('工作流 JSON 解析失败：' + file + '：' + e.message); }
    if (!wf || typeof wf !== 'object' || Array.isArray(wf)) throw new Error('工作流不是 API 格式（应为 节点ID→{class_type,inputs}）：' + file);
    let patched = wf, replaced = 0;
    if (Object.keys(renameMap).length) {
      const r = patchWorkflowNames(wf, renameMap);
      patched = r.workflow; replaced = r.count;
    }
    if (replaced) console.log('[patch] ' + path.basename(file) + '：替换了 ' + replaced + ' 处图片文件名');
    jobs.push({ name: path.basename(file), workflow: patched });
  }
  console.log('[cfg] 待执行任务数：' + jobs.length);

  /* 3) WebSocket 监控 + 串行提交执行 */
  const clientId = 'pi-script-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  const monitor = createMonitor(server, clientId, txt => {
    process.stdout.write('\r[progress] ' + txt + '          ');
  });
  await monitor.connect();
  console.log('[ws] 已连接 ' + wsBase(server));

  const tasks = [];
  let okCount = 0, failCount = 0;

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    console.log('\n[task ' + (i + 1) + '/' + jobs.length + '] ' + job.name + '：提交中…');
    const task = {
      id: i + 1,
      name: job.name,
      time: new Date().toISOString(),
      workflow: job.workflow,
      status: 'fail',
      statusText: '',
      outputs: null,
    };
    try {
      const res = await submitPrompt(server, job.workflow, clientId);
      if (res.error || (res.node_errors && Object.keys(res.node_errors).length)) {
        task.statusText = '提交被服务器拒绝：\n' + describeSubmitRejection(res);
        console.error('[task ' + (i + 1) + '] ❌ ' + task.statusText);
        failCount++;
      } else {
        process.stdout.write('[task ' + (i + 1) + '] prompt_id=' + res.prompt_id + '，执行中…\n');
        const r = await monitor.track(res.prompt_id);
        process.stdout.write('\r' + ' '.repeat(80) + '\r'); // 清掉 progress 行
        if (r.ok) {
          task.status = 'ok';
          task.statusText = '';
          okCount++;
          let outputs = monitor.getOutputs();
          if (!outputs.length) outputs = await fetchTaskOutputs(server, res.prompt_id);
          task.outputs = outputs.length ? outputs : null;
          console.log('[task ' + (i + 1) + '] ✅ 成功，输出 ' + (outputs.length ? outputs.map(o => o.name).join(', ') : '（无）'));
        } else {
          task.statusText = (monitor.getFailInfo() || '任务失败：连接中断') + (monitor.wasInterrupted() ? '（被中断）' : '');
          failCount++;
          console.error('[task ' + (i + 1) + '] ❌ ' + task.statusText);
        }
      }
    } catch (e) {
      task.statusText = '请求失败（检查服务器地址）：' + e.message;
      failCount++;
      console.error('[task ' + (i + 1) + '] ❌ ' + task.statusText);
    }
    tasks.push(task);
  }

  monitor.close();

  /* 4) 保存任务列表到 task 目录 */
  fs.mkdirSync(cfg.taskDir, { recursive: true });
  const outFile = cfg.out
    ? path.join(cfg.taskDir, cfg.out)
    : path.join(cfg.taskDir, 'tasks_' + new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19) + '.json');
  // 与页面「导出任务」格式一致：id/name/time/workflow/status/statusText/outputs
  fs.writeFileSync(outFile, JSON.stringify(tasks.map(t => ({
    id: t.id, name: t.name, time: t.time, workflow: t.workflow,
    status: t.status, statusText: t.statusText, outputs: t.outputs,
  })), null, 2), 'utf8');

  console.log('\n========== 执行完毕 ==========');
  console.log('成功 ' + okCount + ' / 失败 ' + failCount + '（共 ' + jobs.length + '）');
  console.log('任务列表已保存：' + outFile);
  if (Object.keys(renameMap).length) {
    console.log('图片改名映射：' + JSON.stringify(renameMap, null, 2));
  }
  process.exit(failCount ? 1 : 0);
}

main().catch(e => {
  console.error('[fatal] ' + e.message);
  process.exit(1);
});