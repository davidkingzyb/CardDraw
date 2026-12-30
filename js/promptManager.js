"use strict";

/* ============================================================
   ComfyUI 批处理任务管理工具 · 第十一步 · Prompt 管理
   中栏 JSON 展示区一分为二：上半部分继续展示 JSON（app.js 逻辑不变），
   下半部分为本功能的 Prompt 管理。
   数据形态：localStorage 中的字典 { name1: prompt1, name2: prompt2 }，
   本文件内 promptLibrary 对象为唯一事实源，页面由 renderPromptChips
   整体重渲染，任何数据变化都同步更新页面。
   ============================================================ */

const PROMPT_LS_KEY = 'promptLibrary';

/* ===================== DOM 引用（骨架见 index.html） ===================== */
const promptNameInput   = document.getElementById('promptName');
const promptTextInput   = document.getElementById('promptText');
const promptMsgEl       = document.getElementById('promptMsg');
const promptChipsEl     = document.getElementById('promptChips');
const btnSavePrompt      = document.getElementById('btnSavePrompt');
const btnCopyPrompt      = document.getElementById('btnCopyPrompt');
const btnExportPrompts   = document.getElementById('btnExportPrompts');
const btnImportPrompts   = document.getElementById('btnImportPrompts');
const promptImportInput  = document.getElementById('promptImportInput');
const btn2zh=document.getElementById("btn2zh")
const btn2en=document.getElementById("btn2en")

/* ===================== 数据层：localStorage 字典 ===================== */

/* 从 localStorage 读取字典（损坏/缺失时回退空字典，不阻断页面） */
function loadPromptLibrary() {
  try {
    const raw = localStorage.getItem(PROMPT_LS_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
  } catch (e) {
    console.warn('[prompt] localStorage 中的 prompt 字典解析失败，已重置为空：' + e.message);
    return {};
  }
}

/* 唯一事实源：内存中的字典对象 */
let promptLibrary = loadPromptLibrary();

/* 写回 localStorage（唯一持久化入口，保存/删除/导入后都经此持久化） */
function persistPrompts() {
  try {
    localStorage.setItem(PROMPT_LS_KEY, JSON.stringify(promptLibrary));
  } catch (e) {
    console.warn('[prompt] 写入 localStorage 失败：' + e.message);
  }
}

/* 内联反馈提示（8 秒后自动淡出，不打断流程） */
let promptMsgTimer = null;
function showPromptMsg(text, type /* 'error' | 'ok' */) {
  promptMsgEl.textContent = text;
  promptMsgEl.className = 'prompt-msg show ' + (type || '');
  clearTimeout(promptMsgTimer);
  promptMsgTimer = setTimeout(() => { promptMsgEl.className = 'prompt-msg'; }, 8000);
}

/* ===================== 渲染：小按钮列表（数据驱动整体重渲染） ===================== */

function renderPromptChips() {
  promptChipsEl.innerHTML = '';
  for (const name of Object.keys(promptLibrary)) {
    const row = document.createElement('span');
    row.className = 'prompt-chip-row';

    // 名字小按钮：点击后把对应 name / prompt 填入输入框与文本域
    const chip = document.createElement('button');
    chip.className = 'prompt-chip';
    chip.type = 'button';
    chip.textContent = name;
    chip.title = '点击加载该 Prompt（' + String(promptLibrary[name]).length + ' 字）';
    chip.addEventListener('click', () => {
      promptNameInput.value = name;
      promptTextInput.value = promptLibrary[name];
      showPromptMsg('✅ 已加载 Prompt：' + name, 'ok');
    });

    // 删除按钮 ❌：从 localStorage 删除该条目，页面同步更新
    const del = document.createElement('button');
    del.className = 'btn-task-del prompt-del';
    del.type = 'button';
    del.title = '从 localStorage 删除该 Prompt';
    del.textContent = '❌';
    del.addEventListener('click', () => deletePrompt(name));

    row.append(chip, del);
    promptChipsEl.appendChild(row);
  }
}

/* ===================== 保存 ===================== */

function savePrompt() {
  const name = promptNameInput.value.trim();
  if (!name) {
    showPromptMsg('❌ 请先在上方输入名称（name）', 'error');
    promptNameInput.focus();
    return;
  }
  promptLibrary[name] = promptTextInput.value;
  persistPrompts();       // 持久化到 localStorage（字典形式 {name: prompt}）
  renderPromptChips();    // 页面同步更新
  showPromptMsg('✅ 已保存 Prompt：' + name + '（共 ' + Object.keys(promptLibrary).length + ' 条）', 'ok');
}

/* ===================== 删除 ===================== */

function deletePrompt(name) {
  if (!(name in promptLibrary)) return;
  delete promptLibrary[name];
  persistPrompts();
  renderPromptChips();
  // 若删除的正是当前载入编辑框的条目，清空编辑框，保持页面与数据一致
  if (promptNameInput.value.trim() === name) {
    promptNameInput.value = '';
    promptTextInput.value = '';
  }
  showPromptMsg('🗑️ 已删除 Prompt：' + name + '（剩余 ' + Object.keys(promptLibrary).length + ' 条）', 'ok');
}

/* ===================== 导出：字典保存为本地 JSON 文件 ===================== */

function exportPrompts() {
  const data = JSON.stringify(promptLibrary, null, 2);
  const filename = 'prompts.json';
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
  showPromptMsg('⬇️ 已导出 ' + Object.keys(promptLibrary).length + ' 条 Prompt 到本地文件 ' + filename, 'ok');
}

/* ===================== 导入（上传字典） ===================== */

function importPromptsFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = () => showPromptMsg('❌ 文件读取失败，请重试', 'error');
  reader.onload = () => {
    let obj;
    try {
      obj = JSON.parse(reader.result);
    } catch (e) {
      showPromptMsg('❌ JSON 解析失败：' + e.message, 'error');
      return;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      showPromptMsg('❌ 上传的文件不是 {name: prompt} 字典格式', 'error');
      return;
    }
    // 合并导入：同名覆盖，新名追加；持久化并整体重渲染
    let count = 0;
    for (const [k, v] of Object.entries(obj)) {
      promptLibrary[k] = (typeof v === 'string') ? v : String(v);
      count++;
    }
    persistPrompts();
    renderPromptChips();
    showPromptMsg('⬆️ 已导入 ' + count + ' 条 Prompt（共 ' + Object.keys(promptLibrary).length + ' 条）', 'ok');
  };
  reader.readAsText(file);
}

/* ===================== 复制当前文本域中的 Prompt ===================== */

function copyCurrentPrompt() {
  const text = promptTextInput.value;
  if (!text) {
    showPromptMsg('⚠️ 文本域为空，没有可复制的内容', 'error');
    return;
  }
  const done = () => showPromptMsg('📋 已复制当前 Prompt（' + text.length + ' 字）到剪贴板', 'ok');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}

/* execCommand 回退（旧浏览器 / clipboard API 不可用时） */
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  if (ok) done();
  else showPromptMsg('❌ 复制失败，请手动复制文本域内容', 'error');
}

/* ===================== 第十二步 · textarea 控件同步按钮 =====================
   左侧表单中长文本（textarea/提示词）textarea 字段的名称旁挂两个小按钮：
   - ⬆️ 同步到 Prompt 管理：把当前 textarea 值推入下半 Prompt 管理的文本域；
   - ⬇️ 从 Prompt 管理同步：把 Prompt 管理文本域的值拉回当前 textarea（含变更高亮）。
   app.js · createField 在生成长文本字段时调用 addPromptSyncButtons(label, el)。 */

function pushFieldToPromptManager(el) {
  promptTextInput.value = el.value;
  showPromptMsg('➡️ 已将当前 textarea 值同步到 Prompt 管理', 'ok');
}

function pullPromptToField(el) {
  const text = promptTextInput.value;
  if (!text) {
    showPromptMsg('⚠️ Prompt 管理的文本域为空，无法同步回当前 textarea', 'error');
    return;
  }
  // 复用 app.js 的 setElValue：写入值并派发 input/change，触发既有变更高亮链路
  if (typeof setElValue === 'function') setElValue(el, text);
  else { el.value = text; el.dispatchEvent(new Event('input')); }
  showPromptMsg('⬅️ 已将 Prompt 管理内容同步到当前 textarea', 'ok');
}

function addPromptSyncButtons(label, el) {
  label.classList.add('has-sync');

  const push = document.createElement('button');
  push.type = 'button';
  push.className = 'btn-sync';
  push.textContent = '➡️';
  push.title = '将当前 textarea 的值同步到下半 Prompt 管理的文本域';
  push.addEventListener('click', () => pushFieldToPromptManager(el));

  const pull = document.createElement('button');
  pull.type = 'button';
  pull.className = 'btn-sync';
  pull.textContent = '⬅️';
  pull.title = '将 Prompt 管理文本域的值同步到当前 textarea';
  pull.addEventListener('click', () => pullPromptToField(el));

  label.append(push, pull);
}

/* 清除：仅清空编辑控件（name 输入框 + prompt 文本域），不动 localStorage 字典 */
function clearPromptInputs() {
  promptNameInput.value = '';
  promptTextInput.value = '';
  promptNameInput.focus();
  showPromptMsg('🧹 已清空名称与 prompt 文本域（localStorage 字典不变）', 'ok');
}

async function _translate(target){
    var req={"target":target,"text":promptTextInput.value}
    var res=await fetch("/translate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(req),
        })
     var resp=await res.json()
     if(resp.code===1){
         promptTextInput.value=resp.data.translate
         promptNameInput.value+='_'+target
     }else{
         showPromptMsg("翻译错误",resp.msg)
     }
}

function translate2en(){
    _translate('en')
}
function translate2zh(){
    _translate('zh')
}

/* ===================== 事件绑定 ===================== */

document.getElementById('btnClearPrompt').addEventListener('click', clearPromptInputs);
btn2zh.addEventListener('click',translate2zh)
btn2en.addEventListener('click',translate2en)
btnSavePrompt.addEventListener('click', savePrompt);
btnCopyPrompt.addEventListener('click', copyCurrentPrompt);
btnExportPrompts.addEventListener('click', exportPrompts);
btnImportPrompts.addEventListener('click', () => promptImportInput.click());
promptImportInput.addEventListener('change', () => {
  const f = promptImportInput.files && promptImportInput.files[0];
  promptImportInput.value = ''; // 允许重复导入同一文件
  importPromptsFile(f);
});
// 名称输入框回车 = 保存
promptNameInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); savePrompt(); }
});

/* 初始化：把 localStorage 中已有字典渲染为小按钮列表（页面与数据同步） */
renderPromptChips();
