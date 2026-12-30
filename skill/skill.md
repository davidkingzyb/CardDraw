# Skill · ComfyUI 批处理执行

让 agent 能够以脚本方式驱动 ComfyUI：上传图片 → 修改工作流 → 提交任务 → 串行执行 → 保存任务列表。

## 目录约定

```
skill/
├── comfyui_batch.cjs      独立 Node 脚本（零依赖，Node >= 18，建议 22+）
├── api/                   API 格式工作流（节点ID → class_type，脚本直接提交的内容）
├── workflow/              UI 格式工作流（供页面上传使用，脚本不读取）
├── workflows_overview.md  工作流功能说明（第 1 步选工作流时查阅）
└── skill.md               本文件
```

任务列表默认保存到项目根 `task/` 目录，格式与 `index.html` 页面「导出任务」完全一致，可导入页面查看状态与输出预览。
工作流参数修改产生的**临时副本**也放在 `task/` 目录（命名约定 `wf_tmp_<名称>.json`），`skill/api/` 下的原文件视为只读模板，永远不被直接编辑。

## 脚本使用方法

```bash
node skill/comfyui_batch.cjs [选项]
```

| 选项 | 说明 |
|------|------|
| `--server <url>` | ComfyUI 地址，默认取环境变量 `COMFY_SERVER`，否则 `http://127.0.0.1:8188` |
| `--upload <路径>` | 上传图片到 input 目录，**可重复多次**；支持改名 `--upload 本地/a.png=入图名.png` |
| `--workflow <file>` | 待提交的 **API 格式**工作流 JSON（即 `skill/api/` 下的格式），可重复多次，按顺序串行执行 |
| `--task-dir <目录>` | 任务列表保存目录，默认 `<项目根>/task` |
| `--out <文件名>` | 任务列表文件名，默认 `tasks_<时间戳>.json` |
| `--help` | 查看帮助 |

退出码：全部任务成功 = 0；任一失败 = 1（失败原因同时打印到控制台并写入任务列表）。

### 典型用法

```bash
# 单任务：上传参考图 + 提交工作流（工作流先复制到 task/ 作临时副本再改，见工作流程第 2 步）
node skill/comfyui_batch.cjs \
  --upload /path/to/face.jpg \
  --workflow task/wf_tmp_z_image_i2i.json

# 批量：多个工作流串行执行，指定服务器与输出文件名
node skill/comfyui_batch.cjs --server http://192.168.1.10:8188 \
  --upload a.png --upload b.png=b_ref.png \
  --workflow task/wf_tmp_z_image_t2i.json \
  --workflow task/wf_tmp_get_face.json \
  --out my_batch.json
```

## Agent 工作流程（标准操作）

当用户要求用 ComfyUI 执行某个 workflow 时，agent 按以下步骤操作：

1. **选工作流**：先阅读 `skill/workflows_overview.md`（工作流功能说明文件）——其中列有所有工作流的功能、需要修改的主要节点的作用及对应 `skill/api/` 文件中的节点编号；据此确定需求对应的工作流，再到 `skill/api/` 中找到同名 API 格式 JSON（如 `z_image_i2i.json` 是图生图、`qwen3tts_design.json` 是语音合成）。若说明文件中标注该工作流「无 API 版」（如 GeneratorPBR、audio_minimax_music_3），则不能直接用脚本提交，需先告知用户。
2. **改参数**：**不要直接编辑 `skill/api/` 中的文件**——先把选中的 API JSON 复制到项目 `task/` 目录作为临时副本（如 `task/wf_tmp_z_image_i2i.json`），只编辑该副本，保证 `skill/api/` 中的原始工作流不被改坏。在副本中：
   - 替换 `LoadImage` 等节点的 `image` 字段为要上传的图片文件名；
   - 替换 prompt 节点（`CLIPTextEncode`、`PrimitiveStringMultiline` 等）的文本；
   - 按需调整数值字段（尺寸、种子、步数、时长等）。具体改哪些节点、编号是多少，以 `skill/workflows_overview.md` 中该工作流的条目为准。
3. **上传+执行**：运行脚本，用 `--upload` 上传参考图、`--workflow` 指向 **`task/` 中的临时副本**（不是 `skill/api/` 原文件）。
   - 脚本会自动把工作流中与上传图片**原文件名完全相等**的字符串值替换为服务器实际保存的文件名（应对 ComfyUI 同名自动重命名），无需 agent 关心重命名问题；若用 `--upload a.png=自定义名.png` 指定了远端名，请在工作流中直接使用自定义名。
4. **读结果**：执行完毕后查看控制台输出的任务列表文件路径（`task/tasks_*.json`），其中每条任务含 `status`（ok/fail）、`statusText`（失败原因）、`outputs`（输出文件清单，`name` 为 `subfolder/filename`）。
5. **失败重试**：任务失败时依据 `statusText` 定位问题（节点错误会指明节点 ID 与类型），修改工作流后重跑。

## 注意事项

- `skill/api/` 是只读模板库：所有参数修改都在 `task/` 的临时副本上进行，改坏也不影响原工作流；任务完成后临时副本可保留备查或删除。
- 脚本**零依赖、独立运行**，可单独拷贝到任何有 Node 的机器上使用（不引用项目内其它文件）。
- `--workflow` 只接受 API 格式（对象键为节点 ID）；`skill/workflow/` 下的 UI 格式（含 `nodes`/`links` 数组）不能直接提交，需先转换或改用 api/ 目录。
- WebSocket 监控基于 Node 内置全局 `WebSocket`（Node 22+）；进度实时打印，终态（成功/失败/中断）后自动进入下一任务。
- 任务列表文件可被 `index.html` 页面的「导入任务」功能读取，实现脚本与页面共用任务数据。