"use strict";

/* ============================================================
   ComfyUI 批处理任务管理工具 · 应用逻辑
   依赖：json-viewer（CDN Web Component，须在 app.js 之前加载）
   ============================================================ */

/* ===================== 状态 ===================== */
const state = {
  file: null,        // 当前上传的 File 对象
  workflow: null,     // 解析后的工作流对象
};
let selectedTaskId = null; // 当前查看的任务 ID（整体渲染时恢复高亮）

/* ===================== 工具函数 ===================== */

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

function isLongText(s) { return s.includes('\n') || s.length > 50; }

/* 粗略统计节点数（兼容 UI 格式：顶层值为含 class_type 的对象） */
function countNodes(data) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return Object.values(data).filter(v => v && typeof v === 'object' && 'class_type' in v).length || Object.keys(data).length;
  }
  return '-';
}

/* ===================== 第一步 · 上传工作流 ===================== */
const dropzone  = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const msg       = document.getElementById('msg');
const fileMeta  = document.getElementById('fileMeta');
const metaName  = document.getElementById('metaName');
const metaSize  = document.getElementById('metaSize');
const metaNodes = document.getElementById('metaNodes');
const jsonViewer = document.getElementById('jsonViewer');
const jsonEmpty = document.getElementById('jsonEmpty');

function showMsg(text, type /* 'error' | 'ok' */) {
  msg.textContent = text;
  msg.className = 'msg ' + type;
}
function clearMsg() {
  msg.textContent = '';
  msg.className = 'msg';
}

/* 校验 + 读取 + 解析 */
function handleFile(file) {
  if (!file) return;

  // 校验扩展名（大小写不敏感）
  if (!/\.json$/i.test(file.name)) {
    showMsg('❌ 仅支持 .json 工作流文件，收到的是：' + file.name, 'error');
    return;
  }

  const reader = new FileReader();
  reader.onerror = () => showMsg('❌ 文件读取失败，请重试', 'error');
  reader.onload = () => {
    let data;
    try {
      data = JSON.parse(reader.result);
    } catch (e) {
      showMsg('❌ JSON 解析失败：' + e.message, 'error');
      return;
    }

    state.file = file;
    state.workflow = data;

    // 左侧：文件名与大小
    metaName.textContent = file.name;
    metaSize.textContent = formatSize(file.size);
    metaNodes.textContent = countNodes(data);
    fileMeta.classList.add('show');

    // 右侧：json-viewer 树形展示
    jsonEmpty.style.display = 'none';
    jsonViewer.style.display = 'block';
    jsonViewer.setAttribute('data', JSON.stringify(data));

    showMsg('✅ 工作流加载成功：' + file.name + '（' + formatSize(file.size) + '）', 'ok');

    // 第十七步 · 将上传的工作流存入 localStorage 本地工作流库（workflowLibrary.js；未加载时自动降级）
    if (typeof saveWorkflowToLibrary === 'function') saveWorkflowToLibrary(file.name, data);

    // 后续步骤钩子：上传成功后可在此触发表单扫描等
    onWorkflowLoaded(data);
  };
  reader.readAsText(file);
}

/* ===================== 第二步 · 可编辑参数表单 ===================== */
const formPanel  = document.getElementById('formPanel');
const nodeCardsEl = document.getElementById('nodeCards');

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|svg|avif|tiff?|ico)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv|avi|wmv|flv|m4v|mpg|mpeg|3gp)$/i;
/* 第十八步 · 音频字段扩展名（LoadAudio 等节点使用）；webm 归视频，不进此表 */
const AUDIO_EXT = /\.(mp3|wav|ogg|oga|opus|flac|m4a|aac|wma|aif|aiff|mp2|mp1|weba)$/i;

/* 登记表：nodeId -> Map(fieldKey -> { el, original })。
   节点被删除时整行注销，提交时这些字段不做替换、保持工作流默认值。 */
const registry = new Map();
const deletedNodes = new Set();

/* 上传成功钩子：自动扫描工作流，按节点分卡片生成表单；启用提交按钮 */
function onWorkflowLoaded(data) {
  buildForms(data);
  btnSubmit.disabled = false;
  btnSubmit.title = '将当前表单值替换工作流并存入任务数组';
  // 新工作流上传后，右栏展示原始工作流，清除任务选中态
  selectedTaskId = null;
  for (const chip of taskTabs.querySelectorAll('.task-chip')) chip.classList.remove('active');
}

/* 节点类型排序优先级（生成表单前对节点按类型分组排序）：
   0 = prompt 节点（PrimitiveStringMultiline / CLIPTextEncode）
   1 = 媒体加载节点（LoadVideo / LoadImage / LoadAudio）
   2 = 数值/选择节点（PrimitiveInt / PrimitiveFloat / ResolutionSelector）
   3 = 其他节点
   按 class_type 精确匹配（忽略大小写），同组内保持工作流原始顺序（稳定排序）。 */
const NODE_PRIORITY_GROUPS = [
  ['PrimitiveStringMultiline', 'CLIPTextEncode'],
  ['LoadVideo', 'LoadImage', 'LoadAudio'],
  ['PrimitiveInt', 'PrimitiveFloat', 'ResolutionSelector'],
];
function nodeTypePriority(classType) {
  const s = String(classType || '').toLowerCase();
  for (let g = 0; g < NODE_PRIORITY_GROUPS.length; g++) {
    if (NODE_PRIORITY_GROUPS[g].some(t => t.toLowerCase() === s)) return g;
  }
  return NODE_PRIORITY_GROUPS.length; // 其他节点
}

function buildForms(data) {
  nodeCardsEl.innerHTML = '';
  registry.clear();
  deletedNodes.clear();

  // 兼容两种格式：顶层即为 "节点ID" -> 节点对象（含 class_type / inputs），
  // 节点 ID 允许带子图前缀（如 "105:11"）
  const entries = Object.entries(data || {}).filter(([, v]) =>
    v && typeof v === 'object' && !Array.isArray(v) && 'class_type' in v && 'inputs' in v);

  // 生成表单节点前按类型排序：prompt 节点最前，LoadImage/LoadVideo 其次，
  // float 类型节点再次，其他节点最后；仅影响表单展示顺序，不改动原始工作流
  entries.sort((a, b) => nodeTypePriority(a[1].class_type) - nodeTypePriority(b[1].class_type));

  if (!entries.length) { formPanel.style.display = 'none'; return; }
  formPanel.style.display = '';
  for (const [nodeId, node] of entries) {
    nodeCardsEl.appendChild(createNodeCard(nodeId, node));
  }
}

function createNodeCard(nodeId, node) {
  const card = document.createElement('div');
  card.className = 'node-card';
  card.dataset.node = nodeId;

  /* 标题栏：节点 #ID + class_type 徽标 +（有 meta 时）标题徽标 + 删除按钮 */
  const head = document.createElement('div');
  head.className = 'card-head';

  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = '#' + nodeId;
  head.appendChild(title);

  const cls = document.createElement('span');
  cls.className = 'badge class';
  cls.textContent = node.class_type;
  head.appendChild(cls);

  if (node._meta && node._meta.title) {
    const meta = document.createElement('span');
    meta.className = 'badge meta';
    meta.textContent = node._meta.title;
    head.appendChild(meta);
  }

  const del = document.createElement('button');
  del.className = 'btn-del';
  del.title = '删除节点：提交时该节点所有字段保持工作流默认值';
  del.textContent = '❌';
  del.addEventListener('click', () => {
    card.remove();                 // 整个节点卡片从表单移除
    deletedNodes.add(nodeId);      // 字段注销（提交时不做替换）
    registry.delete(nodeId);
  });
  head.appendChild(del);

  const body = document.createElement('div');
  body.className = 'card-body';

  const reg = new Map();
  for (const [key, value] of Object.entries(node.inputs || {})) {
    body.appendChild(createField(key, value, reg));
  }
  registry.set(nodeId, reg);

  card.appendChild(head);
  card.appendChild(body);
  return card;
}

/* 变更绑定：当前值 !== 原始值时，输入框边框变绿 */
function bindChange(el, currentGetter, original) {
  const update = () => el.classList.toggle('changed', currentGetter() !== original);
  el.addEventListener('input', update);
  el.addEventListener('change', update);
}

/* 按值特征自动生成控件 */
function createField(key, value, reg) {
  const field = document.createElement('div');
  field.className = 'field';
  field.dataset.key = key;

  const label = document.createElement('label');
  label.textContent = key;
  field.appendChild(label);

  // 布尔 -> 复选框
  if (typeof value === 'boolean') {
    const row = document.createElement('div');
    row.className = 'check-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = value;
    const txt = document.createElement('span');
    txt.className = 'bool-val';
    txt.textContent = String(value);
    row.append(cb, txt);
    cb.addEventListener('change', () => {
      txt.textContent = String(cb.checked);
      row.classList.toggle('changed', cb.checked !== value);
    });
    reg.set(key, { el: cb, original: value });
    field.appendChild(row);
    return field;
  }

  // 数字 -> number 输入框
  if (typeof value === 'number') {
    const el = document.createElement('input');
    el.type = 'number';
    el.step = 'any';
    el.value = String(value);
    field.appendChild(el);
    reg.set(key, { el, original: value });
    bindChange(el, () => (el.value === '' ? NaN : Number(el.value)), value);
    return field;
  }

  // 字符串：图片路径 / 视频路径 / 长文本 / 普通短文本
  if (typeof value === 'string') {
    if (IMAGE_EXT.test(value)) {
      field.appendChild(buildMediaControl(key, value, 'image', reg));
      return field;
    }
    if (VIDEO_EXT.test(value)) {
      field.appendChild(buildMediaControl(key, value, 'video', reg));
      return field;
    }
    if (AUDIO_EXT.test(value)) {
      field.appendChild(buildMediaControl(key, value, 'audio', reg));
      return field;
    }
    if (isLongText(value)) {
      const el = document.createElement('textarea');
      el.rows = 4;
      el.value = value;
      field.appendChild(el);
      reg.set(key, { el, original: value });
      bindChange(el, () => el.value, value);
      // 第十二步 · textarea 控件：名称旁加两个同步按钮（逻辑在 js/promptManager.js）
      if (typeof addPromptSyncButtons === 'function') addPromptSyncButtons(label, el);
      return field;
    }
    const el = document.createElement('input');
    el.type = 'text';
    el.value = value;
    field.appendChild(el);
    reg.set(key, { el, original: value });
    bindChange(el, () => el.value, value);
    return field;
  }

  // 其他（数组/对象/null）-> JSON 文本编辑框
  const ta = document.createElement('textarea');
  ta.rows = 3;
  ta.dataset.jsonEdit = '1';
  const originalText = JSON.stringify(value, null, 2);
  ta.value = originalText;
  field.appendChild(ta);
  reg.set(key, { el: ta, original: value });
  bindChange(ta, () => ta.value, originalText);
  return field;
}

/* 图片/视频/音频字段：拖放区 + 路径输入框 + 预览（第十八步 · 音频复用同一套） */
function buildMediaControl(key, value, kind /* 'image' | 'video' | 'audio' */, reg) {
  const wrap = document.createElement('div');
  wrap.className = 'media-wrap';

  const drop = document.createElement('div');
  drop.className = 'media-drop';
  const dropTexts = {
    image: '🖼️ 拖入图片到此处（或点击选择文件）',
    video: '🎬 拖入视频到此处（或点击选择文件）',
    audio: '🎵 拖入音频到此处（或点击选择文件）',
  };
  drop.textContent = dropTexts[kind] || dropTexts.image;

  const path = document.createElement('input');
  path.type = 'text';
  path.className = 'path-input';
  path.value = value;
  path.placeholder = '路径 / 文件名（可手工编辑）';

  // kind='image' → <img>, 'video' → <video>, 'audio' → <audio>
  const isVideo = kind === 'video';
  const isAudio = kind === 'audio';
  const tag = isVideo ? 'video' : (isAudio ? 'audio' : 'img');
  const preview = document.createElement(tag); // <img> / <video> / <audio>
  preview.className = 'preview';
  preview.dataset.name=value;
  if (isVideo || isAudio) preview.controls = true;
  if (isVideo) preview.muted = true; // 视频默认静音；音频保留声音

  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = isVideo ? 'video/*' : (isAudio ? 'audio/*' : 'image/*');
  picker.style.display = 'none';

  let objectUrl = null;
  /* 第七步 · 服务器预览状态：
     localName  —— 拖入本地文件的文件名（本地 blob 预览优先，此时不发服务器请求）
     lastTried  —— 最近一次已向服务器请求过的路径值（值未变则复用，不重复请求） */
  let localName = null;
  let lastTried = null;
  let previewTimer = null;

  /* 从服务器拉取 path.value 对应的媒体并在节点卡片内预览（fetch 封装在 runner.js）。
     失败（404/网络/CORS）静默降级，不打断流程。 */
  function refreshServerPreview() {
    clearTimeout(previewTimer);
    if (!path.isConnected) return;
    const v = path.value.trim();
    if (localName) {
      if (v === localName) { lastTried = null; return; } // 本地预览优先
      localName = null; // 路径已改，本地预览失效，可转服务器预览
    }
    if (!v || v === lastTried) return; // 空值 / 值未变 → 复用已有预览，不重复请求
    lastTried = v;

    // 值可能含子目录（如 sub/img.png），拆为 subfolder + filename
    const slash = v.lastIndexOf('/');
    const sub = slash >= 0 ? v.slice(0, slash) : '';
    const name = slash >= 0 ? v.slice(slash + 1) : v;

    fetchViewMedia(name, sub, 'input').then(blob => {
      if (!path.isConnected || path.value.trim() !== v) return; // 卡片已删 / 值又变了
      if (blob) {
        preview.src = URL.createObjectURL(blob);
        preview.style.display = 'block';
      } else {
        preview.removeAttribute('src');
        preview.style.display = 'none';
      }
    });
  }

  function applyMediaFile(f) {
    // 浏览器安全模型拿不到绝对路径，按 ComfyUI 惯例填入文件名
    path.value = f.name;
    localName = f.name; // 本地文件预览优先，取消服务器预览
    // 本地文件用 blob URL 预览
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(f);
    preview.src = objectUrl;
    preview.dataset.name=f.name;
    preview.style.display = 'block';
    // 触发变更高亮
    path.dispatchEvent(new Event('input'));
    // 第十步 · 调用 ComfyUI /upload/image 将文件上传到 input 目录
    uploadToServer(f);
  }

  /* 第十步 · 上传拖入的文件到服务器 input 目录（封装在 runner.js · uploadImage）：
     - 上传中/成功/失败 均在拖放区给出内联反馈；
     - 成功且服务器重命名了文件（同名不覆盖，如 "foo (1).png"）时，以服务器返回的 name 为准回填路径。 */
  function uploadToServer(f) {
    const idleText = drop.textContent;
    let restoreTimer = null;
    const setIdle = txt => {
      clearTimeout(restoreTimer);
      drop.textContent = txt;
      restoreTimer = setTimeout(() => { drop.textContent = idleText; }, 8000);
    };
    setIdle('⏳ 正在上传到服务器 input…');
    uploadImage(f).then(res => {
      if (res && res.name) {
        setIdle('✅ 已上传到 input：' + res.name);
        if (path.isConnected && path.value.trim() !== res.name) {
          // 服务器端同名重命名 → 用实际文件名回填，保证提交的工作流能在 input 目录找到文件
          path.value = res.name;
          localName = res.name;
          path.dispatchEvent(new Event('input')); // 刷新变更高亮/预览链路
        }
      } else {
        setIdle('⚠️ 服务器上传失败（仅本地预览，可手工编辑路径）');
        console.warn('[upload] 上传到 ComfyUI /upload/image 失败：' + f.name);
      }
    });
  }

  drop.addEventListener('click', () => picker.click());
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('dragover');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) applyMediaFile(f);
  });
  picker.addEventListener('change', () => {
    const f = picker.files[0];
    if (f) applyMediaFile(f);
    picker.value = ''; // 允许重复选择同一文件
  });

  bindChange(path, () => path.value, value);

  // 第七步 · 服务器媒体预览：路径变化时防抖刷新；工作流加载/任务点击同步后也会触发
  path.addEventListener('input', () => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshServerPreview, 300);
  });

  wrap.append(drop, path, preview, picker);

  // 注意：此刻 wrap 尚未被 buildForms 挂到文档上，path.isConnected === false，
  // 立即调用会提前返回导致「上传工作流时不预览」。用 setTimeout 推迟到
  // 当前同步流程结束（节点卡片已入 DOM）后再发服务器预览请求。
  setTimeout(refreshServerPreview, 0);
  reg.set(key, { el: path, original: value });
  return wrap;
}

/* 点击选择 */
dropzone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  handleFile(fileInput.files[0]);
  fileInput.value = ''; // 允许重复上传同一文件
});

/* 拖拽上传 */
dropzone.addEventListener('dragover', e => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', e => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  const files = e.dataTransfer.files;
  if (!files.length) return;
  // 取第一个 .json 文件；若有非 json 文件则提示
  const jsonFile = [...files].find(f => /\.json$/i.test(f.name));
  if (!jsonFile) {
    showMsg('❌ 拖入的文件中没有 .json 工作流文件', 'error');
    return;
  }
  if (files.length > 1) {
    showMsg('⚠️ 检测到多个文件，已使用第一个 .json 文件', 'error');
  }
  handleFile(jsonFile);
});

/* 阻止窗口直接拖入文件时浏览器打开该文件 */
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());

/* ===================== 第三步 · 提交 ===================== */
const btnSubmit = document.getElementById('btnSubmit');
const taskTabs  = document.getElementById('taskTabs');

const tasks = []; // 任务数组（数据源）：{ id, name, time, workflow, status, statusText, outputs }
/* 任务状态一律写入任务对象，页面由 renderTaskTabs 从 tasks 整体渲染 —— 数据是唯一事实源 */

/* 读取字段当前值。返回 { ok, value }；ok=false 表示 JSON 解析失败 */
function readFieldValue(rec) {
  const el = rec.el;
  if (el.type === 'checkbox') return { ok: true, value: el.checked };
  if (el.type === 'number') {
    const t = el.value.trim();
    if (t === '') return { ok: true, value: rec.original }; // 清空视为不修改
    const n = Number(t);
    return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
  }
  if (el.dataset.jsonEdit) {
    try { return { ok: true, value: JSON.parse(el.value) }; } catch (e) { return { ok: false }; }
  }
  return { ok: true, value: el.value };
}

/* 深拷贝原始工作流，将登记表中字段的当前值替换进去。
   已删除节点不在登记表中，不做任何替换、保持工作流默认值。 */
function collectTaskWorkflow() {
  const wf = (typeof structuredClone === 'function')
    ? structuredClone(state.workflow)
    : JSON.parse(JSON.stringify(state.workflow));

  const errors = [];
  for (const [nodeId, reg] of registry) {
    if (deletedNodes.has(nodeId)) continue; // 双保险：已删节点跳过
    const node = wf[nodeId];
    if (!node || typeof node !== 'object' || !node.inputs) continue;
    for (const [key, rec] of reg) {
      const r = readFieldValue(rec);
      if (!r.ok) { errors.push('节点 #' + nodeId + ' 字段 ' + key); continue; }
      node.inputs[key] = r.value;
    }
  }
  return { wf, errors };
}

function submitTask() {
  if (!state.workflow) return;
  const { wf, errors } = collectTaskWorkflow();
  if (errors.length) {
    const more = errors.length > 3 ? ' 等 ' + errors.length + ' 处' : '';
    showMsg('❌ 提交失败，JSON 解析错误：' + errors.slice(0, 3).join('、') + more, 'error');
    return;
  }

  tasks.push({
    id: tasks.length + 1, // ID 恒为连续 1..n（删除后 removeTask 会重排），不会重复
    name: state.file ? state.file.name : 'workflow',
    time: new Date(),
    workflow: wf,
    status: '',      // '' | 'running' | 'ok' | 'fail' | 'paused'（第十六步）
    statusText: '',  // 按钮下方状态文本（失败原因 / 成功提示）
    outputs: null,   // 成功任务的输出文件列表 [{filename, subfolder, type, name}]
  });
  renderTaskTabs();
  selectTask(tasks.length); // 自动选中新任务
  showMsg('✅ 已提交任务 ' + tasks.length + '，存入任务数组（共 ' + tasks.length + ' 个任务）', 'ok');
}

/* 任务列表（最右竖直一栏）：整体由 tasks 数组渲染 —— chip 状态类、状态区内容、
   选中高亮全部读自任务对象，任何数据变化都触发整体重渲染，页面与数据始终同步 */
function renderTaskTabs() {
  taskTabs.innerHTML = '';
  for (const task of tasks) {
    const item = document.createElement('div');
    item.className = 'task-item';
    item.dataset.id = String(task.id);

    const chip = document.createElement('button');
    chip.className = 'task-chip' + (task.status ? ' ' + task.status : '');
    chip.dataset.id = String(task.id);
    chip.textContent = '📦 任务 ' + task.id;
    chip.title = task.name + ' · ' + task.time.toLocaleTimeString() + '（点击查看）';
    if (task.id === selectedTaskId) chip.classList.add('active');
    chip.addEventListener('click', () => selectTask(task.id));

    const del = document.createElement('button');
    del.className = 'btn-task-del';
    del.title = '将此任务从任务列表中移出';
    del.textContent = '❌';
    del.addEventListener('click', () => removeTask(task.id));

    const row = document.createElement('div');
    row.className = 'task-chip-row';
    row.append(chip, del);

    const status = document.createElement('div');
    renderTaskStatusBody(status, task); // 状态区内容同样来自任务对象

    item.append(row, status);
    taskTabs.appendChild(item);
  }
}

/* 按钮下方状态区：内容完全由任务对象的 status/statusText/outputs 渲染 */
function renderTaskStatusBody(el, task) {
  el.textContent = '';
  el.className = 'task-status';
  if (task.status === 'fail') {
    el.textContent = task.statusText || '❌ 执行失败';
    el.classList.add('show', 'fail');
  } else if (task.status === 'paused') {
    // 第十六步：暂停的任务，状态区显示暂停说明（黄色）
    el.textContent = task.statusText || '⏸️ 已暂停';
    el.classList.add('show', 'paused');
  } else if (task.status === 'ok') {
    if (task.outputs && task.outputs.length) {
      renderOutputList(el, task.outputs);
      el.classList.add('show', 'ok');
    } else if (task.statusText) {
      el.textContent = task.statusText;
      el.classList.add('show', 'ok');
    }
  }
  // running：状态区留空，chip 以蓝色边框/背景标示执行中；paused：黄色背景 + 状态区说明
}

/* 成功任务的输出文件列表：链接（直达 /view 新标签页）+ 内联预览。
   预览 URL 走 fetchViewMediaUrl 缓存，整体重渲染时不重复请求 /view */
function renderOutputList(el, outputs) {
  const head = document.createElement('div');
  head.textContent = '✅ 成功 · 输出 ' + outputs.length + ' 个文件：';
  el.appendChild(head);
  for (const out of outputs) {
    const a = document.createElement('a');
    a.href = serverBase() + '/view?filename=' + encodeURIComponent(out.filename)
            + '&subfolder=' + encodeURIComponent(out.subfolder || '')
            + '&type=' + encodeURIComponent(out.type || 'output');
    a.target = '_blank';
    a.rel = 'noopener';
    a.title = out.name;
    a.textContent = '↳ ' + out.name;
    el.appendChild(a);

    // 内联预览：按文件名扩展名判断图片/视频/音频，走 /view（type=output）拉取；
    // 扩展名未命中时回退用 executed 消息自带的类别 kind 判断（如 audio 无扩展名输出）
    const name = out.filename || '';
    const isVid = VIDEO_EXT.test(name) || out.kind === 'videos';
    const isImg = IMAGE_EXT.test(name) || out.kind === 'images' || out.kind === 'gifs';
    const isAud = AUDIO_EXT.test(name) || out.kind === 'audio';
    if (!isVid && !isImg && !isAud) continue;
    const pv = document.createElement(isVid ? 'video' : (isAud ? 'audio' : 'img'));
    pv.className = 'preview';
    pv.dataset.name=name
    pv.style.display = 'block';
    if (isVid || isAud) pv.controls = true;
    if (isVid) pv.muted = true;
    el.appendChild(pv);
    fetchViewMediaUrl(out.filename, out.subfolder || '', out.type || 'output').then(url => {
      if (!el.isConnected) return; // 列表已重渲染，旧节点丢弃（URL 已缓存，新节点复用）
      if (url) {
        pv.src = url;
      } else {
        pv.remove(); // 404/网络失败：静默隐藏，仅保留上方链接
      }
    });
  }
}

/* 任务状态唯一写入口：写入任务对象后整体重渲染任务列表 */
function setTaskState(taskId, state /* '' | 'running' | 'ok' | 'fail' */, text) {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;
  task.status = state || '';
  if (text !== undefined) task.statusText = text || '';
  renderTaskTabs();
}

/* 兼容接口：在任务按钮下方显示状态文本（成功绿 / 失败红） */
function setTaskStatus(taskId, text, ok) {
  setTaskState(taskId, ok ? 'ok' : 'fail', text);
}

/* 记录成功任务的输出文件列表（写入任务对象，整体重渲染） */
function setTaskOutputs(taskId, outputs) {
  const task = tasks.find(t => t.id === taskId);
  if (!task) return;
  task.status = 'ok';
  task.outputs = (outputs && outputs.length) ? outputs : null;
  task.statusText = (outputs && outputs.length) ? '' : '✅ 成功（未发现输出文件）';
  renderTaskTabs();
}

/* 从任务列表移出任务：执行中禁止删除；删除后 ID 重排为连续 1..n 并整体重渲染，
   页面与 tasks 数组始终同步（不再出现重复任务编号相互影响） */
function removeTask(id) {
  if (running || paused) {
    showMsg('⚠️ 正在执行或已暂停任务，请等待执行完毕/恢复后再删除', 'error');
    return;
  }
  const idx = tasks.findIndex(t => t.id === id);
  if (idx === -1) return;
  tasks.splice(idx, 1);
  tasks.forEach((t, i) => { t.id = i + 1; }); // 重排：ID 恒为连续 1..n
  renderTaskTabs();

  if (!tasks.length) {
    // 任务删空：右栏回到空提示
    selectedTaskId = null;
    jsonEmpty.textContent = '暂无任务，请点击下方「🚀 提交」生成任务';
    jsonEmpty.style.display = '';
    jsonViewer.style.display = 'none';
  } else {
    // 被删任务若正在展示，回退到第一个任务
    selectTask(tasks[0].id);
  }
  showMsg('🗑️ 已移出任务 ' + id + '（剩余 ' + tasks.length + ' 个任务）', 'ok');
}

/* ===================== 第十四步 · 任务列表导出/导入 ===================== */
const colTasks = document.getElementById('colTasks');
const btnExportTasks = document.getElementById('btnExportTasks');
const btnImportTasks = document.getElementById('btnImportTasks');
const importTasksInput = document.getElementById('importTasksInput');

/* 导出：将当前 tasks 数组序列化为 JSON 文件下载到本地。
   导出每条任务的完整可迁移数据（id/name/time/workflow/status/statusText/outputs），
   以便导入后任务列表状态与输出预览能原样恢复；
   time 以 ISO 字符串导出，导入时重新解析回 Date。返回序列化字符串（便于测试/复用）。 */
function exportTasks() {
  if (!tasks.length) { showMsg('⚠️ 任务列表为空，没有可导出的任务', 'error'); return ''; }
  const data = JSON.stringify(tasks.map(t => ({
    id: t.id,
    name: t.name || '',
    time: (t.time instanceof Date) ? t.time.toISOString() : String(t.time || ''),
    workflow: t.workflow,
    status: t.status || '',
    statusText: t.statusText || '',
    outputs: t.outputs || null,
  })), null, 2);
  const filename = 'tasks.json';
  const a = document.createElement('a');
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } else {
    // 无 createObjectURL 环境（如部分测试环境）回退 data URI
    a.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(data);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  showMsg('📤 已导出 ' + tasks.length + ' 个任务到本地文件 ' + filename, 'ok');
  return data;
}

/* 导入：解析 JSON 文本，校验后将任务追加到 tasks 数组，ID 重排为连续 1..n，
   整体重渲染任务列表并选中第一个新导入任务（复用 selectTask → 表单同步/json-viewer 链路）。
   执行中禁止导入（与删除一致）。返回是否成功。 */
function importTasksFromText(text, sourceName) {
  if (running || paused) {
    showMsg('⚠️ 正在执行或已暂停任务，请等待执行完毕/恢复后再导入', 'error');
    return false;
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) {
    showMsg('❌ 导入失败：JSON 解析错误：' + e.message, 'error');
    return false;
  }
  // 兼容 {tasks:[...]} 包装对象
  if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.tasks)) parsed = parsed.tasks;
  if (!Array.isArray(parsed)) {
    showMsg('❌ 导入失败：文件内容必须是 tasks 数组（JSON 数组）', 'error');
    return false;
  }
  // 仅保留有效任务（须含 workflow 对象），无效条目跳过
  const entries = parsed.filter(t => t && typeof t === 'object' && t.workflow && typeof t.workflow === 'object');
  if (!entries.length) {
    showMsg('❌ 导入失败：数组中没有有效任务（每条任务需包含 workflow 字段）', 'error');
    return false;
  }
  const firstNewId = tasks.length + 1;
  for (const e of entries) {
    let d = e.time ? new Date(e.time) : null;
    if (!d || isNaN(d.getTime())) d = new Date(); // 缺失/非法时间回退为当前时间
    tasks.push({
      id: 0, // 占位，导入完成后统一重排
      name: e.name || '导入任务',
      time: d,
      workflow: e.workflow,
      // 恢复导出时携带的执行状态与输出清单（缺失/非法时回退干净态），
      // 使导入后任务列表的状态显示与输出预览（含 /view 内联图片）能原样呈现
      status: (e.status === 'ok' || e.status === 'fail') ? e.status : '',
      statusText: (typeof e.statusText === 'string') ? e.statusText : '',
      outputs: Array.isArray(e.outputs) && e.outputs.length ? e.outputs : null,
    });
  }
  tasks.forEach((t, i) => { t.id = i + 1; }); // 重排：ID 恒为连续 1..n

  // 工作流适配：无当前工作流 → 用第一个导入任务的工作流生成左栏表单；
  // 已有当前工作流 → 在上传区提示框要求上传与任务匹配的工作流
  let wfHint = '';
  if (!state.workflow) {
    const wf = entries[0].workflow;
    state.workflow = (typeof structuredClone === 'function')
      ? structuredClone(wf) : JSON.parse(JSON.stringify(wf));
    metaName.textContent = '导入自 ' + (sourceName || '文件');
    metaSize.textContent = '-';
    metaNodes.textContent = countNodes(state.workflow);
    fileMeta.classList.add('show');
    onWorkflowLoaded(state.workflow); // 生成表单节点 + 启用提交按钮（清除任务选中态，下方重新选中）
  } else {
    wfHint = '。⚠️ 已有当前工作流，如导入任务与之不匹配，请在第一步上传对应的工作流';
  }

  renderTaskTabs();
  selectTask(firstNewId); // 选中第一个新导入任务，json-viewer/表单同步与点击任务一致
  const skipped = parsed.length - entries.length;
  showMsg('📥 已从' + (sourceName || '文件') + '导入 ' + entries.length + ' 个任务（共 ' + tasks.length + ' 个）'
    + (skipped > 0 ? '，跳过 ' + skipped + ' 个无效条目' : '') + wfHint, wfHint ? 'error' : 'ok');
  return true;
}

/* 导入入口 1：点击按钮选择文件（仅 .json） */
function importTasksFromFile(file) {
  if (!file || !/\.json$/i.test(file.name)) {
    showMsg('❌ 导入仅支持 .json 任务列表文件，收到的是：' + (file ? file.name : '未知文件'), 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => importTasksFromText(String(reader.result), file.name);
  reader.onerror = () => showMsg('❌ 文件读取失败，请重试', 'error');
  reader.readAsText(file);
}

btnExportTasks.addEventListener('click', exportTasks);
btnImportTasks.addEventListener('click', () => importTasksInput.click());
importTasksInput.addEventListener('change', () => {
  const f = importTasksInput.files && importTasksInput.files[0];
  if (f) importTasksFromFile(f);
  importTasksInput.value = ''; // 允许重复导入同一文件
});

/* 导入入口 2：拖放 .json 任务列表文件到右栏任务列表，拖入时高亮反馈 */
colTasks.addEventListener('dragover', e => { e.preventDefault(); colTasks.classList.add('drag-over'); });
colTasks.addEventListener('dragleave', () => colTasks.classList.remove('drag-over'));
colTasks.addEventListener('drop', e => {
  e.preventDefault();
  colTasks.classList.remove('drag-over');
  const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
  const jsonFile = files.find(f => /\.json$/i.test(f.name));
  if (!jsonFile) {
    showMsg('❌ 拖入的文件中没有 .json 任务列表文件', 'error');
    return;
  }
  importTasksFromFile(jsonFile);
});

/* 第六步：点击任务时，把该任务的字段值同步回左栏第二步参数表单。
   只同步未被删除的节点（deletedNodes）；已删除节点卡片不存在，一律不管。 */
function syncFormToTask(task) {
  if (!task || !task.workflow) return;
  const wf = task.workflow;
  for (const [nodeId, reg] of registry) {
    if (deletedNodes.has(nodeId)) continue; // 已删除节点：不显示，忽略
    const inputs = wf[nodeId] && wf[nodeId].inputs;
    if (!inputs) continue;
    for (const [key, rec] of reg) {
      if (!(key in inputs)) continue;
      setElValue(rec.el, inputs[key]);
    }
  }
}

/* 按控件类型把任务值写入输入框，并触发变更高亮刷新 */
function setElValue(el, v) {
  if (el.type === 'checkbox') {
    el.checked = !!v;
  } else if (el.type === 'number') {
    el.value = (typeof v === 'number' && Number.isFinite(v)) ? String(v) : '';
  } else if (el.dataset.jsonEdit) {
    el.value = JSON.stringify(v, null, 2);
  } else {
    el.value = v == null ? '' : String(v);
  }
  // 触发 bindChange 的高亮对比（checkbox 的文本/高亮走 change 监听）
  el.dispatchEvent(new Event('input'));
  el.dispatchEvent(new Event('change'));
}

function selectTask(id) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  selectedTaskId = id; // 整体重渲染时据此恢复高亮
  syncFormToTask(task); // 任务值同步回第二步参数表单（仅未删除节点）
  jsonEmpty.style.display = 'none';
  jsonViewer.style.display = 'block';
  jsonViewer.setAttribute('data', JSON.stringify(task.workflow));
  for (const chip of taskTabs.querySelectorAll('.task-chip')) {
    chip.classList.toggle('active', chip.dataset.id === String(id));
  }
}

btnSubmit.addEventListener('click', submitTask);

/* ===================================================================
   第十三步 · 点击任意预览图片/视频/音频 → 中栏 .preview-box 居中放大展示
   - 表单媒体预览与任务输出内联预览的 <img>/<video>/<audio> 均带 className 'preview'，
     通过全局事件委托统一拦截，不侵入既有生成逻辑；
   - 视频放大后带 controls 播放控件，可直接播放；
   - 图片：滚轮以鼠标为中心缩放，按住拖动平移查看细节；
     每次切换媒体（showBigPreview 重建元素）自动重置为初始居中态。
   =================================================================== */

/* 大图视图状态：scale / x / y（相对初始布局的平移），每次重建元素时重置 */
const bigView = { el: null, scale: 1, x: 0, y: 0, dragging: false, sx: 0, sy: 0, ox: 0, oy: 0 };

function applyBigTransform() {
  if (bigView.el) {
    bigView.el.style.transform =
      `translate(${bigView.x}px, ${bigView.y}px) scale(${bigView.scale})`;
  }
}
function resetBigTransform() {
  bigView.scale = 1; bigView.x = 0; bigView.y = 0;
  bigView.dragging = false;
  applyBigTransform();
}

function showBigPreview(srcEl) {
  const box = document.querySelector('.preview-box');
  if (!box) return;
  box.innerHTML = ''; // 每次只展示一个；切换媒体即回到初始居中显示态
  const isVideo = srcEl.tagName === 'VIDEO';
  const isAudio = srcEl.tagName === 'AUDIO';
  const big = document.createElement(isVideo ? 'video' : (isAudio ? 'audio' : 'img'));
  big.className = 'preview-big';
  big.dataset.name=srcEl.dataset.name;
  big.src = srcEl.currentSrc || srcEl.src; // blob/data URL 或已解析 src，直接复用
  if (isVideo || isAudio) {
    big.controls = true;      // 展示播放控件，可播放
    big.playsInline = true;
  } else {
    big.draggable = false;
    bindImageZoomPan(big);    // 图片：滚轮缩放 + 拖动查看细节
  }
  box.appendChild(big);
  bigView.el = big;
  resetBigTransform(); // 新元素接管视图状态并重置为初始居中态
}

/* 图片滚轮缩放（以鼠标位置为中心）+ 按住拖动平移 */
function bindImageZoomPan(big) {
  big.addEventListener('wheel', e => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const newScale = Math.min(Math.max(bigView.scale * factor, 0.1), 20);
    if (newScale === bigView.scale) return;
    // 以光标为不动点缩放：rect 已含当前 transform，其中心即视觉中心 C
    const rect = big.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const r = newScale / bigView.scale;
    bigView.x = dx * (1 - r) + bigView.x * r;
    bigView.y = dy * (1 - r) + bigView.y * r;
    bigView.scale = newScale;
    applyBigTransform();
  }, { passive: false });

  big.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); // 禁止原生图片拖拽/选中，接管为平移
    bigView.dragging = true;
    bigView.sx = e.clientX; bigView.sy = e.clientY;
    bigView.ox = bigView.x; bigView.oy = bigView.y;
    big.classList.add('dragging');
  });
  document.addEventListener('mousemove', e => {
    if (!bigView.dragging || bigView.el !== big) return;
    bigView.x = bigView.ox + (e.clientX - bigView.sx);
    bigView.y = bigView.oy + (e.clientY - bigView.sy);
    applyBigTransform();
  });
  document.addEventListener('mouseup', () => {
    if (!bigView.dragging || bigView.el !== big) return;
    bigView.dragging = false;
    big.classList.remove('dragging');
  });
}

document.addEventListener('click', e => {
  const t = e.target;
  if (t && t.classList && t.classList.contains('preview')
      && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || t.tagName === 'AUDIO')) {
    showBigPreview(t);
  }
});

function searchMs(){
    var file=document.querySelector(".preview-box img").dataset.name
    var url=`search-ms:displayname=Search%20Results&crumb=System.Generic.String%3A(${file})&crumb=location:C:\\Users\\DKZ\\program\\comfyUI_Data\\`
    console.log(url)
    window.open(url)
}