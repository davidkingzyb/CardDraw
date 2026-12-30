# 🃏 抽卡 · ComfyUI 批处理任务管理工具

2026/12/30 by piO1 vibe coding

一个纯前端的 **ComfyUI 批处理任务提交管理工具**。用户在页面中上传 ComfyUI 工作流（UI 格式 JSON），工具自动扫描工作流并生成可编辑的参数表单；编辑后一键提交为任务，按顺序串行执行、实时监控状态、内联预览输出结果。无构建步骤，浏览器直接打开即用，依赖本地或云端comfyUI服务. 

![chouka](screenshots/chouka.png)

## 功能一览

- **本地工作流库**：上传过的工作流自动存入 `localStorage`，左侧按钮列表一键重新加载，同名覆盖、可删除。
- **可编辑节点参数表单**：按节点分卡片自动生成表单，字段类型按值自动识别——长文本 → textarea、图片/视频/音频路径 → 拖放区 + 路径框 + 预览、数字 → number、布尔 → 复选框、数组/对象 → JSON 编辑框。
  - 图片/视频/音频字段拖入即本地预览，并**自动上传到 ComfyUI 的 input 目录**（同名自动重命名回填）；
  - 工作流中引用的服务器输入文件通过 `/view` 接口自动拉取服务器预览，点击预览可在中栏放大（图片支持滚轮缩放、拖动平移）。
- **任务列表**：提交后任务进入右侧竖直任务栏，点击任务将值同步回表单；任务支持删除（执行中拦截）、导出/导入（含状态与输出清单迁移）。
  - 任务以流式执行挨个执行,不并行
- **Prompt 管理**：中栏下半部分保存/导入/导出/复制命名 prompt 字典；与表单 textarea 字段双向一键同步。
- **执行与监控**：按任务顺序串行提交到 `POST /prompt`，WebSocket 监控进度（progress / success / error / interrupted），任务按钮背景色区分执行中/成功/失败，成功任务展示输出文件链接与内联预览，失败任务显示具体错误原因；支持队列层暂停/恢复（基于 `POST /interrupt`）。
- **Skill（脚本驱动执行）**：`skill/skill.md` 让 AI agent 以脚本方式驱动 ComfyUI 的标准流程——`skill/comfyui_batch.cjs` 是零依赖独立 Node 脚本，支持上传图片、按 API 格式工作流串行提交任务、WebSocket 监控进度、导出与页面互通的任务列表；详见 `skill/skill.md`。
  - **可上传自己工作流到 skill/workflow 和 skill/api 文件夹中，并生成workflows_overview.md**

## 使用方法

1. **打开页面**：通过本地静态服务器打开 `index.html`（推荐，如 `python -m http.server`），或启动 ComfyUI 时加 `--enable-cors-header *`。
2. **配置服务器**：顶栏输入 ComfyUI 地址，默认 `http://127.0.0.1:8188`。
3. **上传工作流**：拖拽或点击上传 `.json` 工作流（UI 格式），左栏自动生成参数表单，工作流同时进入本地工作流库。
4. **编辑参数**：修改表单字段（拖入媒体文件会自动填入文件名并上传到 input），被修改的字段高亮显示。
5. **提交任务**：点击「🚀 提交」，任务加入右侧任务列表；可反复提交形成批处理队列，任务列表可导出/导入备份。
6. **开始任务**：点击「▶️ 开始任务」按顺序串行执行；执行中可「⏸️ 暂停」，之后「▶️ 恢复执行」（被中断任务从头重跑）。
7. **查看结果**：任务按钮变色标记成功/失败，成功任务下方展示输出文件链接与内联预览，点击任意预览可放大查看。

## 项目结构

```
comfyUI_batch/
├── index.html              页面骨架（三栏布局：表单 / JSON+Prompt / 任务列表），引入 CDN json-viewer 与本地脚本
├── css/style.css           全部样式：深色主题、顶栏、三栏布局、节点卡片表单、任务标签、放大预览等
├── js/
│   ├── app.js              应用主逻辑：上传校验、表单自动生成、变更高亮、提交任务、任务列表渲染/删除/导入导出、放大预览
│   ├── runner.js           执行与监控：服务器地址配置、/view 与 /upload/image 接口封装、POST /prompt 提交、WebSocket 进度监控、暂停/恢复
│   ├── promptManager.js    Prompt 管理：字典持久化、保存/删除/导入/导出/复制、与表单 textarea 双向同步、中英翻译按钮
│   └── workflowLibrary.js  本地工作流库：上传即存 localStorage、按钮列表加载/删除
├── api/                    预置工作流 JSON（Server API 格式，按模型分类，供参考/复用）
├── workflow/               预置工作流 JSON（UI 格式，与 api/ 大致对应，供直接上传使用）
├── skill/                  脚本驱动执行能力（供 agent 使用）
│   ├── skill.md            本能力的说明文档（标准操作流程与约定）
│   ├── comfyui_batch.cjs   独立 Node 脚本：上传图片、串行提交 API 工作流、监控并导出任务列表
│   ├── workflows_overview.md  工作流功能说明（选工作流时查阅）
│   ├── api/                API 格式工作流模板（脚本直接提交的内容，只读模板库）
│   └── workflow/            UI 格式工作流（供页面上传使用，脚本不读取）
├── task/                   示例任务数据（face 相关任务的 tasks 导出文件）
├── test/
│   ├── regress.cjs         jsdom 回归测试脚本（104 项断言，覆盖表单/任务/Prompt/工作流库全链路）
│   └── tasks.json          任务列表导出示例
├── screenshots/            截图
├── spec.md                 需求文档（功能演进与实现说明）
└── .gitignore              忽略 node_modules、task、screenshots
```

> 依赖：json-viewer 走 CDN（首次打开需联网）；回归测试依赖 `node_modules` 中的 jsdom（`npm` 安装后即可 `node test/regress.cjs`）。

## 可复用的方法与接口

各 JS 文件均为全局作用域脚本，可直接复用/二次开发：

**`js/runner.js`（ComfyUI 接口封装）**
- `serverBase()` / `wsBase()`：当前服务器 HTTP/WS 地址。
- `fetchViewMedia(filename, subfolder, type)`：封装 `GET /view`，返回 `Promise<Blob|null>`（失败静默 resolve null）。
- `fetchViewMediaUrl(...)`：同上 + objectURL 缓存，避免重复请求。
- `uploadImage(file, subfolder)`：封装 `POST /upload/image`（multipart），返回服务器响应或 null。
- `submitPrompt(workflow)` / `waitTerminal()` / `interruptCurrent()`：提交 `/prompt`、等待终态、中断。
- `describeExecError(d)` / `describeSubmitRejection(res)`：格式化服务器执行错误与提交校验错误。

**`js/app.js`（表单与任务）**
- `handleFile(file)`：上传工作流全链路入口（校验 → 解析 → json-viewer → 表单 → 入库）。
- `buildForms(data)` / `createField(key, value, reg)` / `buildMediaControl(...)`：表单生成核心，字段类型自动识别，媒体控件三用（image/video/audio）。
- `collectTaskWorkflow()` / `submitTask()`：按登记表把表单值替换回工作流并生成任务。
- `renderTaskTabs()` / `setTaskState()` / `setTaskOutputs()`：任务列表数据驱动渲染与状态写入。
- `exportTasks()` / `importTasksFromFile(file)` / `syncFormToTask(task)` / `setElValue(el, v)`：任务导出导入、任务值写回表单。
- `showBigPreview(srcEl)` + 全局点击委托：任意预览媒体点击放大（图片滚轮缩放/拖动）。
- 常量 `IMAGE_EXT` / `VIDEO_EXT` / `AUDIO_EXT` / `NODE_PRIORITY_GROUPS`：媒体扩展名识别与节点排序白名单。

**`js/promptManager.js`（Prompt 字典）**
- `savePrompt()` / `deletePrompt(name)` / `exportPrompts()` / `importPromptsFile(file)`：字典持久化与导入导出。
- `pushFieldToPromptManager(el)` / `pullPromptToField(el)`：textarea 字段与 Prompt 文本域双向同步。

**`js/workflowLibrary.js`（工作流库）**
- `saveWorkflowToLibrary(name, workflow)` / `removeFromWfLibrary(name)` / `loadWorkflowFromLibrary(name)`：localStorage 工作流库的存取。

**`test/regress.cjs`**
- 基于 jsdom 加载 `index.html` 与全部本地脚本做 DOM 级回归，新增功能可按此模式补断言：`node test/regress.cjs`。

## 已知注意事项

1. **本地文件路径**：浏览器安全模型禁止网页读取拖入文件的绝对路径，拖入媒体时自动填入的是**文件名**（对应 ComfyUI input 目录惯例）；如需绝对路径可在路径框手动编辑。
2. **CDN 依赖**：json-viewer 从 unpkg 加载，首次打开需联网；离线使用可将库内联。
3. **CORS**：以 `file://` 直开时 `fetch`/`WebSocket` 访问 ComfyUI 服务器可能被拦截；请用本地静态服务器打开本页，或给 ComfyUI 加 `--enable-cors-header *`。
4. **暂停语义**：ComfyUI Server API 无断点续跑能力，「暂停」实为 `POST /interrupt` 中断当前任务，恢复执行时该任务**从头重跑**。
5. **任务串行执行**：同一时刻仅运行一个任务，按列表顺序依次提交；删除/导入任务在执行中或暂停态会被拦截。
6. **节点排序**：表单节点排序按 `class_type` 精确匹配分组，未列入 `NODE_PRIORITY_GROUPS` 的新节点类型一律落入「其他」组；调整顺序改该常量即可。
