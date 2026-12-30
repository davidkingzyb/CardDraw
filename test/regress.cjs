/* 轻量回归：任务列表竖直栏结构、状态区、runner 错误/输出显示逻辑（jsdom） */
"use strict";
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const root = __dirname + '/..';
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// 去掉外部 CDN 脚本，避免联网
const dom = new JSDOM(html.replace(/<script src="https[^>]+><\/script>/, ''), {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  url: 'http://localhost/',
});
const { window } = dom;
const { document } = window;

// 注入本地脚本（等效于浏览器 <script>：顶层 const/function 共享全局词法环境）
for (const rel of ['js/app.js', 'js/runner.js', 'js/promptManager.js', 'js/workflowLibrary.js']) {
  const s = document.createElement('script');
  s.textContent = fs.readFileSync(path.join(root, rel), 'utf8');
  document.body.appendChild(s);
}

let pass = 0, fail = 0;
function assert(name, cond) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name); }
}

// ---- 1. 结构：最右竖直栏含任务列表 + 提交按钮；顶栏不再含二者 ----
const aside = document.querySelector('main .col-tasks');
assert('存在最右竖直栏 .col-tasks', !!aside);
assert('竖直栏内含 #taskTabs 与 #btnSubmit',
  !!aside.querySelector('#taskTabs') && !!aside.querySelector('#btnSubmit'));
assert('顶栏不再包含 #btnSubmit / #taskTabs',
  !document.querySelector('header #btnSubmit') && !document.querySelector('header #taskTabs'));

// ---- 2. 模拟上传工作流 → 提交多个任务 ----
    const workflow = {
  "6": { class_type: "KSampler", inputs: { seed: 123, steps: 20, denoise: true, positive: "masterpiece, best quality, " + "x".repeat(40) } },
  "9": { class_type: "SaveImage", inputs: { filename_prefix: "out" } },
};
// 通过 FileReader 太繁琐，直接调用内部：构造 File 并触发 change
const File = window.File;
const f = new File([JSON.stringify(workflow)], 'wf.json', { type: 'application/json' });
const fileInput = document.getElementById('fileInput');
// jsdom FileReader 是异步的，用 Promise 等待
window.eval('state.file = null;');
const fileChange = new window.Event('change');
// 手动触发 handleFile：jsdom 支持 FileReader
Object.defineProperty(fileInput, 'files', { value: [f] });
fileInput.dispatchEvent(fileChange);

setTimeout(() => {
  // 提交按钮应可用
  const btnSubmit = document.getElementById('btnSubmit');
  assert('上传后提交按钮启用', !btnSubmit.disabled);

  // 提交 3 次任务
  btnSubmit.click(); btnSubmit.click(); btnSubmit.click();
  const items = document.querySelectorAll('#taskTabs .task-item');
  assert('3 个任务 = 3 个 .task-item', items.length === 3);
  assert('每个任务含按钮+状态区',
    [...items].every(it => it.querySelector('.task-chip') && it.querySelector('.task-status')));
  const chips = document.querySelectorAll('#taskTabs .task-chip');
  assert('任务按钮文本正确', chips[0].textContent.includes('任务 1') && chips[2].textContent.includes('任务 3'));

  // ---- 3. runner：状态区 API ----
  window.eval(`
    setTaskStatus(1, '❌ 节点 #6（KSampler）：TypeError：维度不匹配', false);
    setTaskStatus(2, '✅ 成功 · 输出 1 个文件：', true);
  `);
  // setTaskStatus 会整体重渲染列表，重新查询节点
  const itemsNow = document.querySelectorAll('#taskTabs .task-item');
  const st1 = itemsNow[0].querySelector('.task-status');
  const st2 = itemsNow[1].querySelector('.task-status');
  assert('失败状态显示具体错误且为 fail 类',
    st1.textContent.includes('TypeError：维度不匹配') && st1.className.includes('fail'));
  assert('成功状态为 ok 类', st2.className.includes('ok'));

  // ---- 3.5 删除任务 ----
  const dels = document.querySelectorAll('#taskTabs .btn-task-del');
  assert('每个任务有删除按钮❌', dels.length === 3 && dels[0].textContent === '❌');
  // 删除任务 2
  dels[1].click();
  assert('删除后剩 2 个任务', document.querySelectorAll('#taskTabs .task-item').length === 2);
  assert('tasks 数组同步减为 2', window.eval('tasks.length') === 2);
  // 删除后 ID 重排为连续 1..n，无重复编号
  assert('删除后 ID 重排为 1,2（无重复）', window.eval('tasks.map(t=>t.id).join(",")') === '1,2');
  assert('删除后按钮文本同步重排（任务 1 / 任务 2）',
    document.querySelector('#taskTabs .task-chip').textContent.includes('任务 1') &&
    [...document.querySelectorAll('#taskTabs .task-chip')][1].textContent.includes('任务 2'));
  // 删空全部任务
  document.querySelector('#taskTabs .btn-task-del').click();
  document.querySelector('#taskTabs .btn-task-del').click();
  assert('删空后任务列表为空', document.querySelectorAll('#taskTabs .task-item').length === 0);
  assert('删空后右栏显示空提示', document.getElementById('jsonEmpty').style.display !== 'none');
  // 删除后可继续提交新任务
  document.getElementById('btnSubmit').click();
  assert('删除后可继续提交新任务', document.querySelectorAll('#taskTabs .task-item').length === 1);
  assert('删空后重新提交：新任务 ID 为 1', window.eval('tasks[tasks.length - 1].id') === 1);

  // ---- 3.5b 删除第一个任务 → 后续任务重排，页面与数据同步 ----
  document.getElementById('btnSubmit').click(); // 现有 2 个任务 [1,2]
  assert('再次提交：ID 连续 1,2', window.eval('tasks.map(t=>t.id).join(",")') === '1,2');
  // 删除第一个任务：第二个应变为任务 1，而非保持任务 2
  document.querySelector('#taskTabs .btn-task-del').click();
  assert('删除第一个任务后：剩余任务重排为任务 1',
    window.eval('tasks.map(t=>t.id).join(",")') === '1' &&
    document.querySelector('#taskTabs .task-chip').textContent.includes('任务 1'));
  assert('无重复 ID（Set 大小 === 任务数）',
    window.eval('new Set(tasks.map(t=>t.id)).size') === window.eval('tasks.length'));

  // ---- 3.6 第六步：点击任务 → 任务值同步回第二步参数表单 ----
  // 改表单值并删除节点 #9，再提交一个任务（seed=777，且不含节点9字段）
  const seedInput = document.querySelector('#nodeCards .node-card[data-node="6"] input[type="number"]');
  seedInput.value = '777';
  seedInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  document.querySelector('#nodeCards .node-card[data-node="9"] .btn-del').click();
  document.getElementById('btnSubmit').click(); // 新任务 id = tasks.length+1
  const newTaskId = window.eval('tasks[tasks.length - 1].id');
  // 表单再次漂移到别的值
  seedInput.value = '555';
  // 点击任务胶囊 → 应把任务值同步回表单
  document.querySelector('#taskTabs .task-chip[data-id="' + newTaskId + '"]').click();
  assert('点击任务：seed 同步回任务值 777', seedInput.value === '777');
  // 已删除节点 #9：卡片不存在，同步不产生影响（表单里也不应出现）
  assert('点击任务：已删除节点 #9 仍不存在、被忽略',
    !document.querySelector('#nodeCards .node-card[data-node="9"]'));
  // 同步后再次提交，任务应携带同步后的表单值
  document.getElementById('btnSubmit').click();
  const last = window.eval('tasks[tasks.length - 1].workflow["6"].inputs.seed');
  assert('同步后提交：任务携带表单当前值 777', last === 777);

  // ---- 4. describeSubmitRejection ----
  const desc = window.eval('describeSubmitRejection({error: " Pruned prompt", node_errors: {"6": [{"errors":[{"message":"Invalid seed","type":"value_not_in_list"}]}]}})');
  assert('拒绝错误含 error 与 node_errors 信息',
    desc.includes('Pruned prompt') && desc.includes('Invalid seed') && desc.includes('节点 #6'));

  // ---- 5. fetchTaskOutputs 走 mock ----
  window.eval(`
    globalThis.__mockHist = { "abc": { outputs: { "9": [
      { filename: "out_00001.png", subfolder: "", type: "output" },
      { filename: "out_00002.mp4", subfolder: "sub", type: "output" }
    ] } } };
  `);
  // mock fetch：/history/abc 返回历史，其余返回错误
  const realFetch = window.fetch;
  window.fetch = (url, opts) => {
    if (String(url).includes('/history/abc')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(window.__mockHist) });
    }
    return Promise.resolve({ ok: false });
  };
  window.eval('fetchTaskOutputs("abc")').then(outputs => {
    assert('提取 2 个输出文件', outputs.length === 2);
    assert('子目录路径拼接正确', outputs.some(o => o.name === 'sub/out_00002.mp4' && o.subfolder === 'sub'));

    // ---- 6. 第八步：ws executed 消息聚合输出文件 ----
    window.eval('currentPromptId = "p1"; collectedOutputs = [];');
    window.eval(`onWsMessage({ data: JSON.stringify({ type: "executed", data: {
      node: "12", display_node: "12",
      output: { images: [{ filename: "ComfyUI_00053_.png", subfolder: "", type: "output", id: "x" }] },
      prompt_id: "p1" } }) })`);
    assert('executed 消息聚合到 1 个输出文件', window.eval('collectedOutputs.length') === 1);
    assert('executed 输出字段正确',
      window.eval('collectedOutputs[0].filename') === 'ComfyUI_00053_.png' &&
      window.eval('collectedOutputs[0].type') === 'output');
    // prompt_id 不匹配的消息应被忽略
    window.eval('currentPromptId = "p2";');
    window.eval('onWsMessage({ data: JSON.stringify({ type: "executed", data: { output: { images: [{ filename: "other.png" }] }, prompt_id: "p1" } }) })');
    assert('prompt_id 不匹配的 executed 消息被忽略', window.eval('collectedOutputs.length') === 1);
    window.eval('currentPromptId = null;');

    // setTaskOutputs 渲染链接（重新查询，前面的删除操作已重渲染列表）
    window.eval(`setTaskOutputs(1, __mockHist["abc"].outputs["9"].map(o => ({filename:o.filename, subfolder:o.subfolder, type:o.type, name:(o.subfolder?o.subfolder+"/":"")+o.filename})))`);
    const st1b = document.querySelector('#taskTabs .task-item .task-status');
    const links = st1b.querySelectorAll('a');
    assert('输出链接渲染：2 个 <a>', links.length === 2);
    assert('链接 href 指向 /view 且含 filename/subfolder',
      links[1].getAttribute('href').includes('/view?filename=out_00002.mp4') &&
      links[1].getAttribute('href').includes('subfolder=sub'));

    window.fetch = realFetch;

    // ---- 7. 第十一步：Prompt 管理（localStorage 字典，数据驱动渲染） ----
    const promptName = document.getElementById('promptName');
    const promptText = document.getElementById('promptText');
    const saveBtn = document.getElementById('btnSavePrompt');
    promptName.value = '  p1  '; promptText.value = '提示词一';
    saveBtn.click();
    promptName.value = 'p2'; promptText.value = '提示词二';
    saveBtn.click();
    const lib1 = JSON.parse(window.localStorage.getItem('promptLibrary') || '{}');
    assert('保存后 localStorage 字典为 {name: prompt}',
      lib1.p1 === '提示词一' && lib1.p2 === '提示词二');
    assert('小按钮列表与字典同步（2 个名字按钮）',
      document.querySelectorAll('#promptChips .prompt-chip').length === 2);
    assert('名字保存时去除首尾空格', 'p1' in lib1);
    // 空名称拦截
    promptName.value = '   '; promptText.value = 'x';
    saveBtn.click();
    assert('空名称不入库（仍为 2 条）',
      JSON.parse(window.localStorage.getItem('promptLibrary')).p1 === '提示词一' &&
      Object.keys(JSON.parse(window.localStorage.getItem('promptLibrary'))).length === 2);
    // 点击小按钮 → name / prompt 同步到输入框与文本域
    document.querySelectorAll('#promptChips .prompt-chip')[1].click();
    assert('点击小按钮后 input/textarea 显示对应 name 与 prompt',
      promptName.value === 'p2' && promptText.value === '提示词二');
    // ❌ 删除 → localStorage 与页面同步
    document.querySelectorAll('#promptChips .prompt-del')[0].click();
    const lib2 = JSON.parse(window.localStorage.getItem('promptLibrary'));
    assert('❌ 删除后字典同步移除该条目', !('p1' in lib2) && lib2.p2 === '提示词二');
    assert('❌ 删除后小按钮列表同步更新（剩 1 个）',
      document.querySelectorAll('#promptChips .prompt-chip').length === 1 &&
      document.querySelector('#promptChips .prompt-chip').textContent === 'p2');
    assert('删除非当前载入条目时编辑框不受影响', promptName.value === 'p2');
    // 删除当前载入的条目（p2）→ 编辑框应被清空，保持页面与数据一致
    document.querySelector('#promptChips .prompt-del').click();
    assert('删除当前载入条目后编辑框被清空（页面与数据一致）',
      promptName.value === '' && promptText.value === '');
    // 🧹 清除按钮：清空 name 输入框与 prompt 文本域（不影响 localStorage 字典）
    promptName.value = 'tmp'; promptText.value = '临时内容';
    document.getElementById('btnClearPrompt').click();
    assert('清除按钮清空名称与文本域，字典不变',
      promptName.value === '' && promptText.value === '' &&
      Object.keys(JSON.parse(window.localStorage.getItem('promptLibrary'))).length === 0);
    // 导出（jsdom 无 createObjectURL，走 data URI 回退，仅验证不抛错且提示出现）
    document.getElementById('btnExportPrompts').click();
    assert('导出按钮点击不抛错并给出反馈',
      document.getElementById('promptMsg').className.includes('show'));
    // 导入（上传字典）：FileReader 异步，等待一轮后断言合并结果
    const importInput = document.getElementById('promptImportInput');
    const impFile = new window.File(
      [JSON.stringify({ p3: '导入三', p2: '覆盖二' })], 'prompts.json', { type: 'application/json' });
    Object.defineProperty(importInput, 'files', { value: [impFile], configurable: true });
    importInput.dispatchEvent(new window.Event('change'));
    setTimeout(() => {
      const lib3 = JSON.parse(window.localStorage.getItem('promptLibrary'));
      assert('导入字典合并入库（新增 p3、覆盖 p2）',
        lib3.p3 === '导入三' && lib3.p2 === '覆盖二');
      assert('导入后小按钮列表同步更新（2 个）',
        document.querySelectorAll('#promptChips .prompt-chip').length === 2);
      // 非法 JSON 拦截
      const badFile = new window.File(['not json'], 'bad.json', { type: 'application/json' });
      Object.defineProperty(importInput, 'files', { value: [badFile], configurable: true });
      importInput.dispatchEvent(new window.Event('change'));
      setTimeout(() => {
        assert('非法 JSON 导入被拦截且字典不变',
          document.getElementById('promptMsg').className.includes('error') &&
          Object.keys(JSON.parse(window.localStorage.getItem('promptLibrary'))).length === 2);

        // ---- 8. 第十二步：textarea 控件名称旁的两个同步按钮 ----
        const longTa = document.querySelector('#nodeCards .node-card[data-node="6"] textarea:not([data-json-edit])');
        assert('长文本字段生成 textarea（textarea）控件', !!longTa);
        const syncLabel = longTa ? longTa.closest('.field').querySelector('label') : null;
        assert('textarea 名称旁有且仅有 2 个同步按钮',
          !!syncLabel && syncLabel.querySelectorAll('.btn-sync').length === 2);
        // 非 textarea 字段（数字/布尔/短文本）不加同步按钮
        assert('非 textarea 字段名称旁无同步按钮',
          document.querySelectorAll('#nodeCards .node-card[data-node="9"] label .btn-sync').length === 0);
        // ⬆️ 推送：当前 textarea 值 → Prompt 管理文本域
        const origPositive = longTa.value;
        syncLabel.querySelectorAll('.btn-sync')[0].click();
        assert('⬆️ 按钮将 textarea 值同步到 Prompt 管理文本域',
          document.getElementById('promptText').value === origPositive);
        // ⬇️ 拉回：Prompt 管理文本域 → 当前 textarea（含变更高亮链路）
        longTa.value = '被改过的值';
        syncLabel.querySelectorAll('.btn-sync')[1].click();
        assert('⬇️ 按钮将 Prompt 管理值同步回 textarea 并取消变更高亮',
          longTa.value === origPositive && !longTa.classList.contains('changed'));
        // Prompt 管理为空时拉回被拦截
        document.getElementById('promptText').value = '';
        syncLabel.querySelectorAll('.btn-sync')[1].click();
        assert('Prompt 管理为空时拉回被拦截，textarea 不变',
          longTa.value === origPositive &&
          document.getElementById('promptMsg').className.includes('error'));

        // ---- 第十三步 · 点击预览媒体 → 中栏 preview-box 居中放大展示 ----
        const previewBox = document.querySelector('.preview-box');
        // 图片预览：表单中的 .preview <img>（若有）或自造一个模拟节点
        const anyImgPreview = document.querySelector('img.preview');
        const imgSrcEl = anyImgPreview || (() => {
          const im = document.createElement('img');
          im.className = 'preview';
          im.src = 'blob:fake-img';
          document.body.appendChild(im);
          return im;
        })();
        imgSrcEl.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        const bigImg = previewBox.querySelector('img.preview-big');
        assert('点击图片预览 → preview-box 展示放大图',
          !!bigImg && bigImg.src === imgSrcEl.src);
        // 视频预览：带 controls 可播放
        const vid = document.createElement('video');
        vid.className = 'preview';
        vid.muted = true;
        Object.defineProperty(vid, 'src', { value: 'blob:fake-vid' });
        document.body.appendChild(vid);
        vid.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        const bigVid = previewBox.querySelector('video.preview-big');
        assert('点击视频预览 → preview-box 展示放大视频且带播放控件',
          !!bigVid && bigVid.controls === true);
        assert('放大展示同一时刻仅一个媒体（图片切换为视频后旧图移除）',
          previewBox.querySelectorAll('img.preview-big, video.preview-big').length === 1);
        // 非预览元素点击不影响 preview-box
        const before = previewBox.innerHTML;
        document.querySelector('h1').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        assert('点击非预览元素不影响 preview-box', previewBox.innerHTML === before);

        // ---- 第十三步补充 · 大图滚轮缩放 + 拖动平移 + 切换媒体重置 ----
        imgSrcEl.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); // 先回到图片预览
        const fireWheel = (el, deltaY) => {
          let ev;
          if (typeof window.WheelEvent === 'function') {
            ev = new window.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
          } else {
            ev = new window.Event('wheel', { bubbles: true, cancelable: true });
            Object.defineProperty(ev, 'deltaY', { value: deltaY });
          }
          el.dispatchEvent(ev);
        };
        const md = (el, x, y) => el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
        const mm = (x, y) => document.dispatchEvent(new window.MouseEvent('mousemove', { clientX: x, clientY: y }));
        const mu = () => document.dispatchEvent(new window.MouseEvent('mouseup', {}));

        const bigImg2 = previewBox.querySelector('img.preview-big');
        assert('初始态 transform 为居中无变换', !bigImg2.style.transform || bigImg2.style.transform === 'translate(0px, 0px) scale(1)');
        fireWheel(bigImg2, -100); // 滚轮向上 → 放大
        const scaleAfterZoom = /scale\(([\d.]+)\)/.exec(bigImg2.style.transform);
        assert('滚轮向上滚动放大图片', scaleAfterZoom && parseFloat(scaleAfterZoom[1]) > 1);
        fireWheel(bigImg2, 100); // 滚轮向下 → 缩回
        assert('滚轮向下滚动缩小还原', !/scale\((?!1\))/.test(bigImg2.style.transform) || /scale\(1\)/.test(bigImg2.style.transform));
        fireWheel(bigImg2, -100); // 再放大，便于拖动测试
        md(bigImg2, 100, 100);
        mm(160, 140);
        const tr = bigImg2.style.transform;
        assert('按住拖动平移查看细节（translate 变化）', /translate\(60px, 40px\)/.test(tr));
        assert('拖动中图片带 .dragging 样式钩子', bigImg2.classList.contains('dragging'));
        mu();
        assert('松开后退出拖动态', !bigImg2.classList.contains('dragging'));
        // 切换媒体 → 回到初始居中显示态
        const im2 = document.createElement('img');
        im2.className = 'preview';
        im2.src = 'blob:another-img';
        document.body.appendChild(im2);
        im2.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        const bigImg3 = previewBox.querySelector('img.preview-big');
        assert('切换到另一张图片后回到初始居中态（无缩放/平移）',
          bigImg3 !== bigImg2 &&
          (!bigImg3.style.transform || /scale\(1\)/.test(bigImg3.style.transform)) &&
          /translate\(0px, 0px\)/.test(bigImg3.style.transform));

        // ---- 第十四步 · 任务列表导出/导入 ----
        assert('任务栏内含导出/导入按钮与隐藏文件输入',
          !!document.getElementById('btnExportTasks') &&
          !!document.getElementById('btnImportTasks') &&
          !!document.getElementById('importTasksInput'));

        const baseLen = window.eval('tasks.length');
        // 先给任务 1 制造带输出的成功状态，验证导出携带输出清单
        if (baseLen > 0) window.eval('setTaskOutputs(1, [{ filename: "out_00001.png", subfolder: "", type: "output", name: "out_00001.png" }])');
        const exportText = window.eval('exportTasks()'); // 返回序列化字符串
        assert('导出不修改任务数组', window.eval('tasks.length') === baseLen);
        assert('导出内容含执行状态与输出清单（输出随导出文件迁移）', (() => {
          try {
            const arr = JSON.parse(exportText);
            return Array.isArray(arr) && arr.length === baseLen &&
              arr.some(t => Array.isArray(t.outputs) && t.outputs.length === 1 && t.status === 'ok');
          } catch (e) { return false; }
        })());

        // 导入合法数组（3 条，其中 1 条无效会被跳过；首条携带 outputs+成功状态）
        const importText = JSON.stringify([
          { name: '导入A', time: '2024-01-02T03:04:05.000Z', status: 'ok', outputs: [{ filename: 'out_00002.mp4', subfolder: '', type: 'output', name: 'out_00002.mp4' }], workflow: { '6': { class_type: 'KSampler', inputs: { seed: 42 } } } },
          { name: '无效条目' }, // 无 workflow，应被跳过
          { workflow: { '9': { class_type: 'SaveImage', inputs: {} } } }, // 无 name/time/状态，回退默认干净态
        ]);
        window.eval('state.workflow = null'); // 模拟“无当前工作流”场景 → 导入应采用首任务工作流生成表单
        window.eval(`__r1 = importTasksFromText(${JSON.stringify(importText)}, '导入文件')`);
        assert('合法导入返回成功', window.eval('__r1') === true);
        assert('导入后任务数 = 原有 + 有效条目（无效条目被跳过）',
          window.eval('tasks.length') === baseLen + 2);
        const idSeq = window.eval('JSON.stringify(tasks.map(t => t.id))');
        assert('导入后 ID 重排为连续 1..n',
          idSeq === '[' + Array.from({ length: baseLen + 2 }, (_, i) => i + 1).join(',') + ']');
        assert('任务列表已同步渲染（.task-item 数 = tasks 长度）',
          document.querySelectorAll('#taskTabs .task-item').length === baseLen + 2);
        assert('导入任务 time 解析为 Date（chip 悬停标题含时间）',
          window.eval('tasks[tasks.length - 1].time instanceof Date') === true);
        assert('导入任务状态按导出内容恢复（携带状态/输出，缺失时回退干净态）',
          window.eval('tasks[tasks.length - 1].status === "" && tasks[tasks.length - 1].statusText === "" && tasks[tasks.length - 1].outputs === null') === true);
        assert('导入的带输出任务：outputs 恢复且状态区渲染输出列表', (() => {
          const t = window.eval('tasks.find(t => t.name === "导入A")');
          return !!t && t.status === 'ok' && Array.isArray(t.outputs) && t.outputs.length === 1 &&
            [...document.querySelectorAll('#taskTabs .task-status')].some(el => el.textContent.includes('out_00002.mp4'));
        })());
        assert('无当前工作流时，导入采用首任务工作流生成表单节点',
          window.eval('!!state.workflow') === true &&
          document.querySelectorAll('#nodeCards .node-card').length === 1 &&
          document.getElementById('metaNodes').textContent === '1' &&
          document.getElementById('metaName').textContent.includes('导入自') &&
          !document.getElementById('btnSubmit').disabled);

        // 非法 JSON 拦截
        window.eval(`__r2 = importTasksFromText('{bad json', 'bad.json')`);
        assert('非法 JSON 拦截且任务数组不变',
          window.eval('__r2') === false && window.eval('tasks.length') === baseLen + 2);
        // 非数组拦截
        window.eval(`__r3 = importTasksFromText(JSON.stringify({ foo: 1 }), 'obj.json')`);
        assert('非数组内容拦截', window.eval('__r3') === false);
        // 无有效条目拦截
        window.eval(`__r4 = importTasksFromText(JSON.stringify([{ name: 'x' }]), 'empty.json')`);
        assert('无数组内无有效任务时拦截', window.eval('__r4') === false);
        // {tasks:[...]} 包装对象兼容
        window.eval(`__r5 = importTasksFromText(JSON.stringify({ tasks: [{ name: '包装', workflow: { '1': { class_type: 'X', inputs: {} } } }] }), 'wrap.json')`);
        assert('{tasks:[...]} 包装对象兼容导入',
          window.eval('__r5') === true && window.eval('tasks.length') === baseLen + 3);
        assert('已有当前工作流时，导入在提示框提示上传匹配的工作流',
          document.getElementById('msg').textContent.includes('已有当前工作流') &&
          document.getElementById('msg').textContent.includes('请在第一步上传对应的工作流'));

        // 导入后任务列表其他功能正常：删除 → ID 重排
        window.eval('removeTask(1)');
        assert('导入后可正常删除任务且 ID 重排',
          window.eval('tasks.length') === baseLen + 2 &&
          window.eval('JSON.stringify(tasks.map(t => t.id))') ===
            '[' + Array.from({ length: baseLen + 2 }, (_, i) => i + 1).join(',') + ']');

        // 执行中禁止导入（与删除一致）
        window.eval('running = true');
        window.eval(`__r6 = importTasksFromText(${JSON.stringify(importText)})`);
        assert('执行中导入被拦截', window.eval('__r6') === false && window.eval('tasks.length') === baseLen + 2);
        window.eval('running = false');

        // ---- 第十六步 · 暂停任务与恢复执行 ----
        const btnPause = document.getElementById('btnPause');
        assert('顶栏含暂停按钮且空闲时禁用', !!btnPause && btnPause.disabled === true);
        btnPause.click(); // 空闲时点击无作用
        assert('空闲时点击暂停不改变状态',
          window.eval('running') === false && window.eval('paused') === false &&
          window.eval('pauseRequested') === false);
        // 暂停态拦截：删除任务 / 导入任务
        window.eval('running = false; paused = true;');
        const lenPaused = window.eval('tasks.length');
        window.eval('removeTask(1)');
        assert('暂停态删除任务被拦截', window.eval('tasks.length') === lenPaused);
        window.eval(`__r8 = importTasksFromText(${JSON.stringify(importText)})`);
        assert('暂停态导入任务被拦截', window.eval('__r8') === false);
        // 暂停态下「开始任务」被拦截（resumeRun 前置检查：paused 时 runAll 直接返回）
        window.eval('paused = false; running = true');
        window.eval('runAll()'); // running 中重复点击开始任务应直接返回，不抛错
        assert('执行中重复点击开始任务被拦截', window.eval('running') === true);
        window.eval('running = false');
        // 暂停中断的 ws 消息 → 任务标为 paused（非 fail）
        window.eval(`
          setTaskState(1, 'running', '');
          pauseRequested = true;
          currentPromptId = 'pX'; currentTaskIndex = 0;
          settleCurrent = (r) => { globalThis.__pausedResult = r; };
          onWsMessage({ data: JSON.stringify({ type: 'execution_interrupted', data: { prompt_id: 'pX' } }) });
        `);
        assert('暂停请求下的 execution_interrupted → 任务标为 paused 而非 fail',
          window.eval("tasks.find(t => t.id === 1).status") === 'paused' &&
          window.eval('__pausedResult') === 'paused' &&
          document.querySelector('#taskTabs .task-chip.paused') !== null);
        // 非暂停请求下的 execution_interrupted → 仍视为失败
        window.eval(`
          pauseRequested = false;
          settleCurrent = (r) => { globalThis.__failResult = r; };
          onWsMessage({ data: JSON.stringify({ type: 'execution_interrupted', data: { prompt_id: 'pX' } }) });
        `);
        assert('非暂停请求的中断消息仍视为失败',
          window.eval('__failResult') === 'fail' &&
          window.eval("tasks.find(t => t.id === 1).status") === 'fail');
        window.eval('settleCurrent = null; currentPromptId = null; currentTaskIndex = -1;');

        // ---- 第十七步 · 本地工作流库（上传时存入 localStorage） ----
        const wfChipsEl = document.getElementById('wfLibraryChips');
        assert('左侧上传面板内含本地工作流库容器 #wfLibraryChips',
          !!wfChipsEl && wfChipsEl.parentElement.querySelector('#dropzone') !== null);
        assert('工作流库容器位于拖放区上方（DOM 顺序）',
          !!(wfChipsEl && wfChipsEl.compareDocumentPosition(document.getElementById('dropzone')) & window.Node.DOCUMENT_POSITION_FOLLOWING));
        const wfSaved = JSON.parse(window.localStorage.getItem('workflowLibrary') || '[]');
        assert('上传工作流时自动存入 localStorage（key workflowLibrary）',
          Array.isArray(wfSaved) && wfSaved.length === 1 && wfSaved[0].name === 'wf.json' &&
          wfSaved[0].workflow && wfSaved[0].workflow['6'] && wfSaved[0].workflow['6'].class_type === 'KSampler');
        assert('工作流按钮上显示工作流名称',
          document.querySelectorAll('#wfLibraryChips .wf-chip').length === 1 &&
          document.querySelector('#wfLibraryChips .wf-chip').textContent === 'wf.json');
        // 点击按钮 → 作为当前工作流加载（内部走 FileReader，异步，下一轮定时器断言）
        window.eval('state.workflow = null;');
        document.querySelector('#wfLibraryChips .wf-chip').click();
        setTimeout(() => {
          assert('点击工作流按钮：作为当前工作流加载（state/文件信息栏/表单/提交按钮）',
            window.eval('!!state.workflow') === true &&
            document.getElementById('metaName').textContent === 'wf.json' &&
            document.querySelectorAll('#nodeCards .node-card').length === 2 &&
            document.getElementById('btnSubmit').disabled === false);
          // 重复加载同名工作流幂等：不产生重复条目
          assert('重复点击同名按钮不产生重复条目（同名覆盖）',
            JSON.parse(window.localStorage.getItem('workflowLibrary')).length === 1);
          // ❌ 从 localStorage 删除
          document.querySelector('#wfLibraryChips .wf-del').click();
          assert('❌ 删除后 localStorage 与按钮列表同步移除',
            JSON.parse(window.localStorage.getItem('workflowLibrary') || '[]').length === 0 &&
            document.querySelectorAll('#wfLibraryChips .wf-chip').length === 0 &&
            window.eval('wfLibrary.length') === 0);
          // 删除不影响已加载的当前工作流
          assert('删除工作流库条目不影响当前已加载工作流',
            window.eval('!!state.workflow') === true &&
            document.querySelectorAll('#nodeCards .node-card').length === 2);

          // ---- 第十八步 · 音频支持：字段识别 / 拖放上传 / 排序 / 放大预览 / 输出预览 ----
          const fetchCalls = [];
          window.fetch = (url) => { fetchCalls.push(String(url)); return Promise.resolve({ ok: false }); };
          if (!window.URL.createObjectURL) window.URL.createObjectURL = () => 'blob:fake'; // jsdom 无此 API，浏览器中存在
          const audioWorkflow = {
            '1': { class_type: 'KSampler', inputs: { seed: 1 } },
            '2': { class_type: 'LoadAudio', inputs: { audio: 'ref.m4a' } },
            '3': { class_type: 'LoadImage', inputs: { image: 'in.png' } },
            '4': { class_type: 'CLIPTextEncode', inputs: { text: 'hi' } },
            '5': { class_type: 'PrimitiveFloat', inputs: { value: 1.5 } },
          };
          window.eval('buildForms(' + JSON.stringify(audioWorkflow) + ')');
          // 音频字段：拖放区文案 + <audio> 预览 + 文件选择 accept=audio/*
          const audioCard = document.querySelector('#nodeCards .node-card[data-node="2"]');
          const audioDrop = audioCard.querySelector('.media-drop');
          const audioPv = audioCard.querySelector('audio.preview');
          const audioPicker = audioCard.querySelector('input[type="file"]');
          assert('音频字段生成拖放区（🎵 文案）',
            !!audioDrop && audioDrop.textContent.includes('🎵') && audioDrop.textContent.includes('音频'));
          assert('音频字段生成 <audio> 预览控件且带 controls',
            !!audioPv && audioPv.controls === true);
          assert('音频字段文件选择 accept=audio/*', !!audioPicker && audioPicker.accept === 'audio/*');
          // 拖入音频文件 → 文件名填入路径框 + 变更高亮 + 自动调用 /upload/image 上传
          const audioFile = new window.File(['fake-audio'], 'drop.mp3', { type: 'audio/mpeg' });
          const dropEv = new window.Event('drop', { bubbles: true });
          Object.defineProperty(dropEv, 'dataTransfer', { value: { files: [audioFile] } });
          audioDrop.dispatchEvent(dropEv);
          const audioPath = audioCard.querySelector('.path-input');
          assert('拖入音频文件 → 文件名填入路径框并变更高亮',
            audioPath.value === 'drop.mp3' && audioPath.classList.contains('changed'));
          assert('拖入音频自动调用 /upload/image 上传（复用视频同一接口）',
            fetchCalls.some(u => u.includes('/upload/image')));
          // 节点排序：LoadAudio 与 LoadImage 同组（媒体加载），LoadImage/LoadVideo 之后是数值节点
          const nodeOrder = [...document.querySelectorAll('#nodeCards .node-card')].map(el => el.dataset.node);
          assert('LoadAudio 与 LoadImage 同属媒体加载组（排序聚集，prompt 节点最前）',
            nodeOrder.join(',') === '4,2,3,5,1');
          // 点击音频预览 → preview-box 放大展示（带 controls）
          audioPv.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          const bigAud = document.querySelector('.preview-box audio.preview-big');
          assert('点击音频预览 → preview-box 展示放大音频且带播放控件',
            !!bigAud && bigAud.controls === true);
          // 任务输出内联预览：.wav 输出文件名 → <audio> 预览元素
          window.eval(`setTaskOutputs(1, [{ filename: 'out_00003.wav', subfolder: '', type: 'output', name: 'out_00003.wav' }])`);
          assert('任务输出内联预览：音频输出文件生成 <audio> 预览',
            !!document.querySelector('#taskTabs .task-status audio.preview'));
          // 扩展名异常时回退用 executed 消息的 kind 判断（如 kind='audio' 无扩展名输出）
          window.eval(`setTaskOutputs(1, [{ filename: 'noext_out', subfolder: '', type: 'output', kind: 'audio', name: 'noext_out' }])`);
          assert('扩展名未命中时按 kind=audio 回退生成 <audio> 预览',
            !!document.querySelector('#taskTabs .task-status audio.preview'));
          window.fetch = undefined; // 还原（jsdom 无原生 fetch）

          console.log(`\n结果：${pass} 通过，${fail} 失败`);
          process.exit(fail ? 1 : 0);
        }, 100);
      }, 100);
    }, 100);
  });
}, 300);